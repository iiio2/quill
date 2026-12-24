import { beforeEach, describe, expect, it, vi } from 'vitest'
import { deliveryKey, sendRejections, type DeliveryRecord, type RowEvent } from '../server/utils/delivery'

type Options = Parameters<typeof sendRejections>[0]

const person = (n: number) => ({ Name: `Ann`, Email: `p${n}@x.com`, Role: 'Engineer' })
const accepted = { data: { id: 'id' }, error: null, headers: null }
const refused = (name: string, statusCode: number | null) => ({ data: null, error: { name, statusCode, message: name }, headers: null })

let records: Map<string, DeliveryRecord>
let events: RowEvent[]
let send: ReturnType<typeof vi.fn>

beforeEach(() => {
  records = new Map()
  events = []
  send = vi.fn(async () => accepted)
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

function run(rows: Record<string, unknown>[], overrides: Partial<Options> = {}) {
  return sendRejections({
    rows,
    emailColumn: 'Email',
    nameColumn: 'Name',
    roleColumn: 'Role',
    fromEmail: 'hr@x.com',
    send: send as unknown as Options['send'],
    log: {
      getItem: async key => records.get(key) ?? null,
      setItem: async (key, value) => { records.set(key, value) },
      removeItem: async (key) => { records.delete(key) },
    },
    abortSignal: new AbortController().signal,
    emit: async (event) => { events.push(event) },
    pauseMs: 0,
    ...overrides,
  })
}

const recipients = () => send.mock.calls.map(([email]) => email.to)
const last = () => events.at(-1)

describe('completeness', () => {
  it('gives all 500 rows a final status', async () => {
    const summary = await run(Array.from({ length: 500 }, (_, i) => person(i)))
    expect(summary).toEqual({ sent: 500, failed: 0, skipped: 0 })
    expect(new Set(recipients()).size).toBe(500)
  })

  it('skips rows without a valid address', async () => {
    expect(await run([{ Email: '' }, { Email: 'nope' }, person(1)])).toEqual({ sent: 1, failed: 0, skipped: 2 })
  })

  it('stops after five failures in a row', async () => {
    send.mockResolvedValue(refused('validation_error', 422))
    const summary = await run(Array.from({ length: 20 }, (_, i) => person(i)))
    expect(summary).toMatchObject({ failed: 5, stopReason: expect.stringContaining('5') })
    expect(send).toHaveBeenCalledTimes(5)
  })

  it('stops when cancelled, and keeps a record of what was sent', async () => {
    const controller = new AbortController()
    send.mockImplementation(async () => {
      if (send.mock.calls.length === 2) controller.abort()
      return accepted
    })
    const rows = [person(1), person(2), person(3)]
    expect(await run(rows, { abortSignal: controller.signal })).toMatchObject({ sent: 2, stopReason: 'Stopped' })

    send.mockClear()
    expect(await run(rows)).toEqual({ sent: 1, failed: 0, skipped: 2 })
    expect(recipients()).toEqual(['p3@x.com'])
  })
})

describe('duplicates', () => {
  it('does not email a candidate again when the file is retried', async () => {
    await run([person(1), person(2)])
    send.mockClear()
    // Reordered, extended, and with a different name column picked by the agent.
    await run([person(3), person(2), person(1)], { nameColumn: undefined })
    expect(recipients()).toEqual(['p3@x.com'])
    expect(last()).toMatchObject({ status: 'skipped', reason: expect.stringContaining('Already emailed') })
  })

  it('retries an unknown outcome with the same idempotency key', async () => {
    send.mockResolvedValueOnce(refused('application_error', null))
    await run([person(1)])
    expect(last()?.status).toBe('failed')
    await run([person(1)])
    const [first, second] = send.mock.calls.map(([, options]) => options.idempotencyKey)
    expect(first).toBe(deliveryKey(person(1), 'p1@x.com'))
    expect(second).toBe(first)
  })

  it.each([
    ['is older than the idempotency window', { status: 'pending', at: '2020-01-01T00:00:00.000Z' }],
    ['cannot be read', '' as never],
  ])('does not resend when an unfinished record %s', async (_case, record) => {
    records.set(deliveryKey(person(1), 'p1@x.com'), record as DeliveryRecord)
    expect(await run([person(1)])).toMatchObject({ sent: 0, failed: 1 })
    expect(send).not.toHaveBeenCalled()
  })

  it('forgets a message the provider clearly rejected, so it can be retried later', async () => {
    send.mockResolvedValueOnce(refused('validation_error', 422))
    await run([person(1)])
    expect(records.size).toBe(0)
  })

  it('keeps an older unknown outcome even if the retry is rejected', async () => {
    send.mockResolvedValueOnce(refused('application_error', null)).mockResolvedValueOnce(refused('validation_error', 422))
    await run([person(1)])
    await run([person(1)])
    expect(records.size).toBe(1)
  })

  it('does not send when the record cannot be written', async () => {
    const log = { getItem: async () => null, setItem: async () => { throw new Error('disk full') }, removeItem: async () => {} }
    expect(await run([person(1)], { log })).toMatchObject({ sent: 0, failed: 1 })
    expect(send).not.toHaveBeenCalled()
  })
})

it('waits and retries when Resend rate limits', async () => {
  send.mockResolvedValueOnce(refused('rate_limit_exceeded', 429))
  expect(await run([person(1)])).toMatchObject({ sent: 1, failed: 0 })
})

it('test mode sends only to the test address, records nothing and can be repeated', async () => {
  await run([person(1), person(2)], { testTo: 'me@x.com' })
  await run([person(1)], { testTo: 'me@x.com' })
  expect(recipients()).toEqual(['me@x.com', 'me@x.com', 'me@x.com'])
  expect(records.size).toBe(0)
})
