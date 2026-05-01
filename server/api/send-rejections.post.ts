import { Resend } from 'resend'
import * as v from 'valibot'
import { rejectionAgent } from '../agents/rejection'

const RowSchema = v.record(v.string(), v.unknown())

const BodySchema = v.object({
  rows: v.array(RowSchema),
  filename: v.optional(v.string()),
})

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i
const NAME_KEYS = ['name', 'candidate_name', 'candidatename', 'full_name', 'fullname', 'first_name', 'firstname']
const ROLE_KEYS = ['role', 'position', 'job', 'job_title', 'jobtitle']
const EMAIL_KEYS = ['email', 'e-mail', 'to', 'address', 'recipient']

function pickField(row: Record<string, unknown>, candidates: string[]): string | undefined {
  for (const key of Object.keys(row)) {
    if (candidates.includes(key.toLowerCase())) {
      const val = row[key]
      if (typeof val === 'string' && val.trim()) return val.trim()
    }
  }
  return undefined
}

function pickEmail(row: Record<string, unknown>): string | undefined {
  const named = pickField(row, EMAIL_KEYS)
  if (named && EMAIL_RE.test(named)) return named
  for (const val of Object.values(row)) {
    if (typeof val === 'string' && EMAIL_RE.test(val.trim())) return val.trim()
  }
  return undefined
}

function buildPrompt(row: Record<string, unknown>) {
  const name = pickField(row, NAME_KEYS)
  const role = pickField(row, ROLE_KEYS)
  const lines = [
    'Write a respectful interview rejection email for this candidate.',
    name ? `Candidate name: ${name}` : 'Candidate name: (unknown)',
    role ? `Role applied for: ${role}` : 'Role: (unknown)',
  ]
  return lines.join('\n')
}

export default defineEventHandler(async (event) => {
  const apiKey = useRuntimeConfig().googleGenerativeAiApiKey
  const fromEmail = useRuntimeConfig().resendFromEmail
  const testTo = useRuntimeConfig().resendTestTo

  if (!apiKey) {
    throw createError({ statusCode: 500, statusMessage: 'RESEND_API_KEY is not set' })
  }
  if (!fromEmail) {
    throw createError({ statusCode: 500, statusMessage: 'RESEND_FROM_EMAIL is not set' })
  }

  const raw = await readBody(event)
  const { rows } = v.parse(BodySchema, raw)

  const resend = new Resend(apiKey)
  const stream = createEventStream(event)

  const total = rows.length
  const send = async () => {
    await stream.push({ event: 'start', data: JSON.stringify({ total, testMode: Boolean(testTo) }) })

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!
      const recipient = pickEmail(row)

      if (!recipient) {
        await stream.push({
          event: 'row',
          data: JSON.stringify({ index: i, status: 'skipped', reason: 'no email column' }),
        })
        continue
      }

      const target = testTo || recipient

      await stream.push({
        event: 'row',
        data: JSON.stringify({ index: i, recipient, target, status: 'sending' }),
      })

      try {
        const { output } = await rejectionAgent.generate({ prompt: buildPrompt(row) })

        const result = await resend.emails.send({
          from: fromEmail,
          to: target,
          subject: output.subject,
          text: output.body,
        })

        if (result.error) {
          await stream.push({
            event: 'row',
            data: JSON.stringify({
              index: i,
              recipient,
              target,
              status: 'failed',
              error: result.error.message,
            }),
          })
          continue
        }

        await stream.push({
          event: 'row',
          data: JSON.stringify({
            index: i,
            recipient,
            target,
            status: 'sent',
            id: result.data?.id,
            subject: output.subject,
          }),
        })
      }
      catch (cause) {
        await stream.push({
          event: 'row',
          data: JSON.stringify({
            index: i,
            recipient,
            target,
            status: 'failed',
            error: (cause as Error).message,
          }),
        })
      }
    }

    await stream.push({ event: 'done', data: JSON.stringify({ total }) })
    await stream.close()
  }

  send().catch(async (cause) => {
    await stream.push({ event: 'error', data: JSON.stringify({ error: (cause as Error).message }) })
    await stream.close()
  })

  return stream.send()
})
