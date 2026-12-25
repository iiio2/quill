// @vitest-environment node
import { LangChainTracer } from '@langchain/core/tracers/tracer_langchain'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runExtractor } from '../server/agents/extractor'
import { createOrchestrator, type OrchestratorEvent } from '../server/agents/orchestrator'

type Item = Record<string, unknown>
interface Reply { status?: string, incomplete_details?: Item, output: Item[] }
interface OpenAIRequest { store: boolean, include: string[], input: Item[], text?: { format?: Item }, tools: Item[] }

let requests: OpenAIRequest[]
let events: OrchestratorEvent[]
let replies: (Item[] | Reply | Response)[]
let callId: number

const call = (name: string, args: unknown = {}): Item => ({
  type: 'function_call',
  id: `fc_${++callId}`,
  call_id: `call_${callId}`,
  name,
  arguments: typeof args === 'string' ? args : JSON.stringify(args),
  status: 'completed',
})
const say = (text: string, phase?: 'commentary' | 'final_answer'): Item => ({
  type: 'message', id: `msg_${++callId}`, role: 'assistant', status: 'completed', phase, content: [{ type: 'output_text', text, annotations: [] }],
})
const refuse = (): Item => ({ ...say(''), content: [{ type: 'refusal', refusal: 'I cannot help with that' }] })
const cutOff = (...output: Item[]): Reply => ({ status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, output })
const pick = (kind: 'name' | 'role', column: string | null) => call(`pick_${kind}_column`, { column, reason: 'r' })

beforeEach(() => {
  requests = []
  events = []
  replies = []
  callId = 0
  vi.spyOn(console, 'error').mockImplementation(() => {})
  // Only the network is faked, so these tests see exactly what would reach OpenAI.
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    init.signal?.throwIfAborted()
    requests.push(JSON.parse(String(init.body)))
    // The last reply repeats, which lets a test loop forever.
    const reply = replies.length > 1 ? replies.shift()! : replies[0]!
    if (reply instanceof Response) return reply
    // LangGraph replaces messages that share an id, so each response needs its own, as in the real API.
    return Response.json({ id: `resp_${requests.length}`, object: 'response', status: 'completed', model: 'gpt-6-luna', ...(Array.isArray(reply) ? { output: reply } : reply) })
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

const rows = [
  { Candidate: 'Ann Lee', Job: 'Engineer', Email: 'ann@x.com', Phone: '+1 555 123 4567' },
  { Candidate: 'Bob Ray', Job: 'Designer', Email: 'bob@x.com', Phone: '+1 555 765 4321' },
]

function plan(signal = new AbortController().signal, input: Record<string, unknown>[] = rows) {
  return createOrchestrator({
    rows: input,
    filename: 'ann@x.com.csv',
    openaiApiKey: 'test',
    emit: async (event) => { events.push(event) },
  }).plan(signal)
}

const lastInput = () => JSON.stringify(requests.at(-1)!.input)

function expectPrivate() {
  for (const request of requests) {
    expect(request.store).toBe(false)
    expect(request.include).toContain('reasoning.encrypted_content')
    expect(JSON.stringify(request)).not.toMatch(/ann@x|bob@x|555 123|555 765/)
  }
}

describe('orchestrator', () => {
  it('returns the chosen columns and reports each step in order', async () => {
    replies = [
      [call('inspect_columns')],
      [call('pick_name_column', { column: 'Candidate', reason: 'names' }), call('pick_role_column', { column: 'Job', reason: 'roles' })],
      [say('Done')],
    ]
    expect(await plan()).toEqual({ nameColumn: 'Candidate', roleColumn: 'Job' })
    expect(events.map(e => e.type)).toEqual([
      'tool-call', 'tool-result', 'tool-call', 'tool-call', 'log', 'log', 'tool-result', 'tool-result',
    ])
    expect(events[1]).toMatchObject({ toolName: 'inspect_columns', result: { totalRows: 2 } })
    expect(events[4]).toEqual({ type: 'log', message: 'Name column → "Candidate". Reason: names' })
    expect(events[6]).toEqual({ type: 'tool-result', toolName: 'pick_name_column', result: { ok: true, column: 'Candidate' } })
    expect(requests).toHaveLength(3)
    expectPrivate()
  })

  it('maps a masked column name back to the real one', async () => {
    replies = [[pick('name', '[email]@x.com'), pick('role', null)], [say('Done')]]
    expect(await plan(undefined, [{ 'ann@x.com': 'Ann' }])).toEqual({ nameColumn: 'ann@x.com', roleColumn: undefined })
    expectPrivate()
    expect(JSON.stringify(events)).not.toContain('ann@x.com')
  })

  it.each(['LANGSMITH_TRACING', 'LANGCHAIN_TRACING_V2'])('keeps real column names out of traces with %s', async (variable) => {
    vi.stubEnv(variable, 'true')
    vi.stubEnv('LANGSMITH_API_KEY', 'test')
    const traced: string[] = []
    vi.spyOn(LangChainTracer.prototype, 'onRunCreate').mockImplementation(async (run) => { traced.push(JSON.stringify(run)) })
    vi.spyOn(LangChainTracer.prototype, 'onRunUpdate').mockImplementation(async (run) => { traced.push(JSON.stringify(run)) })
    replies = [[pick('name', '[email]@x.com'), pick('role', null)], [say('Done')]]
    expect(await plan(undefined, [{ 'ann@x.com': 'Ann' }])).toMatchObject({ nameColumn: 'ann@x.com' })
    expect(traced.join()).toContain('[email]@x.com')
    expect(traced.join()).not.toContain('ann@x.com')
  })

  it('uses the last choice, including when the agent goes back to none', async () => {
    replies = [
      [call('pick_name_column', { column: 'Job', reason: 'r' }), call('pick_name_column', { column: 'Candidate', reason: 'r' })],
      [call('pick_role_column', { column: 'Job', reason: 'r' })],
      [call('pick_role_column', { column: null, reason: 'r' })],
      [say('Done')],
    ]
    expect(await plan()).toMatchObject({ nameColumn: 'Candidate', roleColumn: undefined })
  })

  it('reports why the agent aborted', async () => {
    replies = [[call('abort_run', { reason: 'an invoice' })], [say('Stopped')]]
    expect(await plan()).toMatchObject({ abortReason: 'an invoice' })
  })

  it('lets the agent recover from a wrong column and from invalid arguments', async () => {
    replies = [
      [pick('role', null)],
      [call('pick_name_column', { column: 'Nope', reason: 'r' })],
      [call('pick_name_column', { column: 5 })],
      [call('pick_name_column', { column: 'Candidate', reason: 'r' })],
      [say('Done')],
    ]
    expect(await plan()).toMatchObject({ nameColumn: 'Candidate' })
    expect(events).toContainEqual({ type: 'log', message: 'Tool pick_name_column failed' })
    expect(events).toContainEqual(expect.objectContaining({ type: 'tool-result', result: { ok: false, error: expect.stringContaining('Unknown column "Nope"') } }))
  })

  // Any of these returning normally would start sending emails.
  it('fails when the agent does not finish in 10 steps', async () => {
    replies = [[pick('name', 'Candidate'), pick('role', 'Job')], [call('inspect_columns')]]
    await expect(plan()).rejects.toThrow('did not finish in 10 steps')
    expect(requests).toHaveLength(10)
  })

  it.each([
    ['refuses', () => [refuse()], 'refusal'],
    ['is cut off', () => cutOff(say('Do')), 'length'],
    ['is cut off after a tool call', () => cutOff(call('inspect_columns')), 'length'],
  ])('fails when the model %s, even with both columns chosen', async (_case, reply, reason) => {
    replies = [[pick('name', 'Candidate'), pick('role', 'Job')], reply()]
    await expect(plan()).rejects.toThrow(`did not complete its reply (${reason})`)
  })

  it('fails when the agent finishes without choosing both columns', async () => {
    replies = [[pick('name', 'Candidate')], [say('Done')]]
    await expect(plan()).rejects.toThrow('without choosing')
  })

  it('fails when the agent tries to abort with invalid arguments, even with both columns chosen', async () => {
    replies = [[pick('name', 'Candidate'), pick('role', 'Job')], [call('abort_run')], [say('Stopped')]]
    await expect(plan()).rejects.toThrow('tried to abort')
  })

  it('fails when the model sends malformed arguments', async () => {
    replies = [[call('pick_name_column', '{"column":')]]
    await expect(plan()).rejects.toThrow('malformed')
  })

  it('fails when OpenAI rejects the request', async () => {
    replies = [Response.json({ error: { message: 'bad key' } }, { status: 401 })]
    await expect(plan()).rejects.toThrow()
    expect(requests).toHaveLength(1)
  })

  it('fails when the user stops the run', async () => {
    const controller = new AbortController()
    replies = [[call('inspect_columns')]]
    const running = createOrchestrator({
      rows,
      openaiApiKey: 'test',
      emit: async () => controller.abort(),
    }).plan(controller.signal)
    await expect(running).rejects.toThrow()
    expect(requests.length).toBeLessThan(3)
  })
})

describe('extractor', () => {
  const document = { summary: 's', documentType: 'candidate list', fieldsJson: '{}', tags: ['hr'] }
  const csv = { kind: 'csv' as const, filename: 'ann@x.com.csv', fields: Object.keys(rows[0]!), rows }

  it('inspects the file and returns the structured document', async () => {
    replies = [
      [call('list_columns')],
      [call('sample_rows', { n: 1 }), call('get_column_stats', { column: 'Email' })],
      [say(JSON.stringify(document))],
    ]
    expect(await runExtractor(csv, 'test')).toEqual(document)
    expect(requests[0]!.text?.format).toMatchObject({ type: 'json_schema', strict: true, schema: { additionalProperties: false } })
    expect(requests[0]!.tools).toHaveLength(4)
    expect(lastInput()).toContain('Ann Lee')
    expect(lastInput()).toContain('[email]@x.com')
    expectPrivate()
  })

  it('replays earlier steps without fields OpenAI does not accept as input', async () => {
    const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'secret' }
    replies = [[reasoning, call('list_columns')], [say(JSON.stringify(document))]]
    await runExtractor(csv, 'test')
    const input = requests[1]!.input
    expect(input).toContainEqual(expect.objectContaining({ type: 'reasoning', encrypted_content: 'secret' }))
    expect(input).toContainEqual(expect.objectContaining({ type: 'function_call_output', call_id: 'call_1' }))
    expect(lastInput()).not.toContain('parsed')
  })

  it('ignores commentary written before the final answer', async () => {
    replies = [[say('Checking {the} file', 'commentary'), say(JSON.stringify(document), 'final_answer')]]
    expect(await runExtractor(csv, 'test')).toEqual(document)
    expect(requests).toHaveLength(1)
  })

  it('stops asking the model when the upload is cancelled', async () => {
    const controller = new AbortController()
    replies = [[call('list_columns')]]
    const fakeFetch = fetch
    vi.stubGlobal('fetch', (...args: Parameters<typeof fetch>) => {
      if (requests.length === 1) controller.abort()
      return fakeFetch(...args)
    })
    await expect(runExtractor(csv, 'test', controller.signal)).rejects.toThrow()
    expect(requests).toHaveLength(1)
  })

  it('asks again twice when the answer is not JSON, then fails', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    replies = [[say('sorry')]]
    const failure = expect(runExtractor(csv, 'test')).rejects.toThrow()
    while (requests.length < 3) await vi.advanceTimersByTimeAsync(1000)
    await failure
    expect(requests).toHaveLength(3)
  })

  it.each([
    ['has the wrong shape', () => [say('{"summary":"s"}')]],
    ['never comes', () => [call('list_columns')]],
    ['is refused', () => [refuse()]],
    ['is cut off', () => cutOff(say('{"summary":'))],
  ])('fails when the answer %s', async (_case, reply) => {
    replies = [reply()]
    await expect(runExtractor(csv, 'test')).rejects.toThrow()
    expect(requests.length).toBeLessThanOrEqual(8)
  })
})
