// @vitest-environment happy-dom
import { flushPromises, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import * as emailColumns from '../app/utils/email-columns'
import { inTurn } from '../app/utils/in-turn'

// Nuxt auto-imports these at build time; plain Vitest does not.
for (const [name, value] of Object.entries({ ...vue, ...emailColumns, inTurn })) vi.stubGlobal(name, value)

type Row = Record<string, string>
type Status = 'sending' | 'sent' | 'failed'

const ANN = { email: 'ann@x.com', role: 'Designer' }

/** Rows returned for each uploaded file; a promise keeps that file loading. */
let uploads: Record<string, Row[] | Promise<Row[]>>
let sendMode: 'live' | 'test'
/** Handles /api/run. The filename says which card is asking. */
let run: (filename: string, init: RequestInit) => Response | Promise<Response>
let runs: string[]
let page: VueWrapper

function sse(...events: [name: string, data: object][]) {
  return new Response(events.map(([name, data]) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`).join(''))
}

function finished(status: Status = 'sent', recipient = 'Ann@x.com') {
  return sse(
    ['plan-start', { total: 1, columns: ['email'], testMode: sendMode === 'test' }],
    ['row', { index: 0, recipient, status }],
    ['plan-done', { sent: 1, failed: 0, skipped: 0, aborted: false }],
  )
}

function rateLimited(retryAfter?: string) {
  return new Response('{}', { status: 429, headers: retryAfter ? { 'Retry-After': retryAfter } : {} })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

async function addFiles(...names: string[]) {
  const input = page.get('input[type=file]')
  Object.defineProperty(input.element, 'files', { value: names.map(name => new File(['x'], name)), configurable: true })
  await input.trigger('change')
  await flushPromises()
}

const card = (name: string) => page.findAllComponents({ name: 'FileCard' }).find(c => c.text().includes(name))!
const button = (name: string, label: string) => card(name).findAll('button').find(b => b.text().startsWith(label))

async function click(name: string, label: string) {
  await button(name, label)!.trigger('click')
  await flushPromises()
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 0, 1, 14, 0) })
  // Fresh modules, so a pause from one test does not reach the next.
  vi.resetModules()
  uploads = { 'a.csv': [ANN], 'b.csv': [{ ...ANN, role: 'Engineer' }], 'c.csv': [{ email: 'cy@x.com' }] }
  sendMode = 'live'
  run = () => finished()
  runs = []

  vi.stubGlobal('$fetch', async (_url: string, { body }: { body: FormData }) => {
    const { name } = body.get('file') as File
    return {
      filename: name,
      kind: 'csv',
      parseMeta: { bytes: 1, truncated: false },
      sendMode,
      structured: {
        summary: '',
        documentType: 'list',
        fields: {},
        sheets: [{ name, rows: await uploads[name], truncated: false }],
      },
    }
  })
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const { filename } = JSON.parse(init.body as string)
    runs.push(filename)
    return run(filename, init)
  })

  const { default: FileCard } = await import('../app/components/FileCard.vue')
  const { default: Index } = await import('../app/pages/index.vue')
  page = mount(Index, { global: { components: { FileCard } } })
})

afterEach(() => {
  page.unmount()
  vi.useRealTimers()
})

it('warns when an address is also in another file', async () => {
  await addFiles('a.csv', 'b.csv', 'c.csv')
  expect(card('b.csv').text()).toContain('1 of these addresses is also in another file')
  expect(card('c.csv').text()).not.toContain('also in another file')
})

it.each<Status>(['sent', 'sending'])('still warns about a "%s" address after its file is removed', async (status) => {
  const slow = deferred<Row[]>()
  uploads['b.csv'] = slow.promise
  run = () => finished(status)

  await addFiles('a.csv', 'b.csv')
  await click('a.csv', 'Confirm')
  await click('a.csv', 'Remove')
  slow.resolve([{ ...ANN, role: 'Engineer' }])
  await flushPromises()

  expect(card('b.csv').text()).toContain('1 of these addresses may already have been emailed')
})

it.each([
  ['the send failed', 'live', 'failed'],
  ['only a test email went out', 'test', 'sent'],
] as const)('does not call an address emailed when %s', async (_why, mode, status) => {
  sendMode = mode
  run = () => finished(status)
  await addFiles('a.csv')
  await click('a.csv', 'Confirm')
  await click('a.csv', 'Remove')
  await addFiles('b.csv')
  expect(card('b.csv').text()).not.toContain('already have been emailed')
})

it('sends queued files in turn and never sends a cancelled one', async () => {
  const first = deferred<Response>()
  run = filename => (filename === 'a.csv' ? first.promise : finished())

  await addFiles('a.csv', 'b.csv', 'c.csv')
  await click('a.csv', 'Confirm')
  await click('b.csv', 'Confirm')
  await click('c.csv', 'Confirm')
  expect(runs).toEqual(['a.csv'])

  await click('b.csv', 'Cancel')
  first.resolve(finished())
  await flushPromises()
  expect(runs).toEqual(['a.csv', 'c.csv'])
  expect(button('b.csv', 'Confirm')).toBeDefined()
})

it('holds back the queue on a 429 and lets every file be sent again later', async () => {
  const first = deferred<Response>()
  run = () => first.promise
  await addFiles('a.csv', 'c.csv')
  await click('a.csv', 'Confirm')
  await click('c.csv', 'Confirm')
  first.resolve(rateLimited('90'))
  await flushPromises()

  // The queued file never reached the server, and both can be confirmed again.
  expect(runs).toEqual(['a.csv'])
  const retryAt = new Date(2026, 0, 1, 14, 2).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  for (const name of ['a.csv', 'c.csv']) {
    expect(card(name).text()).toContain(`Try again at ${retryAt}`)
    expect(button(name, 'Confirm')).toBeDefined()
  }

  // Too early: no request.
  run = () => finished()
  vi.setSystemTime(Date.now() + 89_000)
  await click('a.csv', 'Confirm')
  expect(runs).toEqual(['a.csv'])

  vi.setSystemTime(Date.now() + 1_000)
  await click('a.csv', 'Confirm')
  await click('c.csv', 'Confirm')
  expect(runs).toEqual(['a.csv', 'a.csv', 'c.csv'])
  expect(card('a.csv').text()).toContain('1 sent')
  expect(card('a.csv').text()).not.toContain('Try again at')
})

it('waits a minute when a 429 does not say how long', async () => {
  run = () => rateLimited()
  await addFiles('a.csv')
  await click('a.csv', 'Confirm')
  vi.setSystemTime(Date.now() + 59_000)
  await click('a.csv', 'Confirm')
  expect(runs).toHaveLength(1)
  vi.setSystemTime(Date.now() + 1_000)
  await click('a.csv', 'Confirm')
  expect(runs).toHaveLength(2)
})
