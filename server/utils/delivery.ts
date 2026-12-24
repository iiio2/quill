import { createHash } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import type { Resend } from 'resend'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i
/** Resend forgets idempotency keys after 24 hours; stay safely inside that. */
const RETRY_WINDOW_MS = 23 * 60 * 60_000
const MAX_FAILURES_IN_A_ROW = 5
const MAX_RATE_LIMIT_RETRIES = 3
/** Resend allows two requests per second by default. */
const PAUSE_MS = 600

const MAYBE_SENT = 'An earlier attempt may have reached this person. Check Resend before emailing them again'

/** "pending" means a send was started and its outcome is not known. */
export interface DeliveryRecord {
  status: 'pending' | 'sent'
  at: string
}

export interface DeliveryLog {
  getItem: (key: string) => Promise<unknown>
  setItem: (key: string, value: DeliveryRecord) => Promise<void>
  removeItem: (key: string) => Promise<void>
}

export interface RowEvent {
  type: 'row'
  index: number
  recipient?: string
  target?: string
  status: 'sending' | 'sent' | 'failed' | 'skipped'
  subject?: string
  id?: string
  error?: string
  reason?: string
}

export interface DeliverySummary {
  sent: number
  failed: number
  skipped: number
  stopReason?: string
}

interface DeliveryOptions {
  rows: Record<string, unknown>[]
  /** Chosen by the user, never by the model: it decides who gets emailed. */
  emailColumn: string
  nameColumn?: string
  roleColumn?: string
  fromEmail: string
  /** Test mode: every email goes here, and repeat runs are allowed. */
  testTo?: string
  send: Resend['emails']['send']
  log: DeliveryLog
  abortSignal: AbortSignal
  emit: (event: RowEvent) => Promise<void>
  pauseMs?: number
}

function pickValue(row: Record<string, unknown>, column: string | undefined): string | undefined {
  if (!column) return undefined
  const raw = row[column]
  if (typeof raw !== 'string') return undefined
  return raw.trim() || undefined
}

/**
 * Identifies one candidate's row. It ignores the row's position and the filename, so a file
 * that was edited or renamed between attempts still matches. Hashed: no addresses on disk.
 */
export function deliveryKey(row: Record<string, unknown>, recipient: string): string {
  const cells = Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1))
  return createHash('sha256').update(JSON.stringify([recipient.toLowerCase(), cells])).digest('hex')
}

/** Handles every row in order. Each one ends as sent, failed or skipped unless the run stops. */
export async function sendRejections(opts: DeliveryOptions): Promise<DeliverySummary> {
  const { rows, emailColumn, nameColumn, roleColumn, fromEmail, testTo, send, log, abortSignal, emit } = opts
  const pauseMs = opts.pauseMs ?? PAUSE_MS
  const summary: DeliverySummary = { sent: 0, failed: 0, skipped: 0 }
  let failuresInARow = 0

  // An abort ends the wait early; the loop then sees the signal and stops.
  const pause = (ms: number) => sleep(ms, undefined, { signal: abortSignal }).catch(() => {})

  async function deliver(row: Record<string, unknown>, index: number): Promise<RowEvent> {
    const recipient = pickValue(row, emailColumn)
    const base = { type: 'row' as const, index, recipient }
    if (!recipient || !EMAIL_RE.test(recipient)) {
      const reason = recipient ? 'Invalid email address' : 'No email address'
      return { ...base, status: 'skipped', reason }
    }

    const target = testTo || recipient
    const key = testTo ? undefined : deliveryKey(row, recipient)
    const previous = key ? await log.getItem(key) as Partial<DeliveryRecord> | null : null
    if (previous?.status === 'sent') {
      return { ...base, target, status: 'skipped', reason: `Already emailed on ${previous.at?.slice(0, 10)}` }
    }
    // Past the window Resend would treat a retry as a new email. An unreadable record lands here too.
    if (previous !== null && !(Date.now() - Date.parse(previous.at ?? '') < RETRY_WINDOW_MS)) {
      return { ...base, target, status: 'failed', error: MAYBE_SENT }
    }

    await emit({ ...base, target, status: 'sending' })
    // Written before sending, so a crash cannot leave a sent email without a record.
    if (key && previous === null) await log.setItem(key, { status: 'pending', at: new Date().toISOString() })

    const { subject, text } = buildRejectionEmail({ name: pickValue(row, nameColumn), role: pickValue(row, roleColumn) })
    const attempt = () => send({ from: fromEmail, to: target, subject, text }, key ? { idempotencyKey: key } : {})

    let result = await attempt()
    for (let retry = 1; result.error?.name === 'rate_limit_exceeded' && retry <= MAX_RATE_LIMIT_RETRIES; retry++) {
      await pause(pauseMs * 2 ** retry)
      if (abortSignal.aborted) break
      result = await attempt()
    }

    if (result.error) {
      console.error(`[run] Resend rejected row ${index}:`, result.error)
      const { name, statusCode } = result.error
      if (name === 'invalid_idempotent_request' || name === 'concurrent_idempotent_requests') {
        return { ...base, target, status: 'failed', error: MAYBE_SENT }
      }
      // A 4xx means nothing was sent. After a timeout or 5xx we cannot tell, so the record stays.
      const rejected = statusCode !== null && statusCode < 500
      if (key && previous === null && rejected) await log.removeItem(key)
      return { ...base, target, status: 'failed', error: 'The email provider did not accept this message' }
    }

    if (key) {
      await log.setItem(key, { status: 'sent', at: new Date().toISOString() })
        // The email is out. The pending record still protects against a duplicate.
        .catch(cause => console.error(`[run] could not record row ${index} as sent:`, cause))
    }
    return { ...base, target, status: 'sent', id: result.data.id, subject }
  }

  for (const [index, row] of rows.entries()) {
    if (abortSignal.aborted) return { ...summary, stopReason: 'Stopped' }

    const outcome = await deliver(row, index).catch((cause): RowEvent => {
      console.error(`[run] sending row ${index} failed:`, cause)
      return { type: 'row', index, recipient: pickValue(row, emailColumn), status: 'failed', error: 'Sending failed' }
    })
    if (outcome.status !== 'sending') summary[outcome.status]++
    await emit(outcome)

    if (outcome.status === 'skipped') continue
    failuresInARow = outcome.status === 'failed' ? failuresInARow + 1 : 0
    if (failuresInARow >= MAX_FAILURES_IN_A_ROW && index < rows.length - 1) {
      return { ...summary, stopReason: `${MAX_FAILURES_IN_A_ROW} emails in a row failed` }
    }
    if (index < rows.length - 1) await pause(pauseMs)
  }
  return summary
}
