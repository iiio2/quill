import { Resend } from 'resend'
import * as v from 'valibot'
import { createOrchestrator, type OrchestratorEvent } from '../agents/orchestrator'

const RowSchema = v.record(v.string(), v.unknown())

const BodySchema = v.object({
  rows: v.pipe(v.array(RowSchema), v.minLength(1), v.maxLength(MAX_ROWS)),
  emailColumn: v.pipe(v.string(), v.minLength(1)),
  // What the user saw when they confirmed; must still match the server's setting.
  mode: v.picklist(['live', 'test']),
  filename: v.optional(v.pipe(v.string(), v.maxLength(255))),
})

export default defineEventHandler(async (event) => {
  // Shared by all users, because they share one Resend account.
  rateLimit(event, 'run', 10, 60 * 60_000)

  const config = useRuntimeConfig(event)
  const openaiApiKey = config.openaiApiKey
  const apiKey = config.resendApiKey
  const fromEmail = config.resendFromEmail
  const testTo = config.resendTestTo
  const mode = resolveSendMode(config)

  if (!openaiApiKey) throw createError({ statusCode: 500, statusMessage: 'NUXT_OPENAI_API_KEY is not set' })
  if (!apiKey) throw createError({ statusCode: 500, statusMessage: 'NUXT_RESEND_API_KEY is not set' })
  if (!fromEmail) throw createError({ statusCode: 500, statusMessage: 'NUXT_RESEND_FROM_EMAIL is not set' })
  if (mode === 'disabled') {
    throw createError({ statusCode: 409, statusMessage: 'Sending is off: set NUXT_RESEND_TEST_TO or NUXT_LIVE_SENDING=true' })
  }

  // Browsers cannot send this type cross-site without a CORS preflight.
  const contentType = getRequestHeader(event, 'content-type')?.split(';')[0]?.trim().toLowerCase()
  if (contentType !== 'application/json') {
    throw createError({ statusCode: 415, statusMessage: 'Content-Type must be application/json' })
  }
  assertBodySize(event, MAX_REQUEST_BYTES)

  const body = v.safeParse(BodySchema, await readBody(event))
  if (!body.success) {
    throw createError({ statusCode: 400, statusMessage: `invalid request: expected 1-${MAX_ROWS} rows, emailColumn and mode` })
  }
  const { rows, filename, emailColumn } = body.output

  if (body.output.mode !== mode) {
    throw createError({ statusCode: 409, statusMessage: 'The sending mode changed. Upload the file again and re-confirm.' })
  }
  if (!rows.some(row => Object.hasOwn(row, emailColumn))) {
    throw createError({ statusCode: 400, statusMessage: 'emailColumn is not in the file' })
  }

  const stream = createEventStream(event)

  // Closing the page or pressing Stop drops the connection, which ends the run.
  const controller = new AbortController()
  event.node.res.on('close', () => controller.abort())

  const emit = async (e: OrchestratorEvent) => {
    if (controller.signal.aborted) return
    await stream.push({ event: e.type, data: JSON.stringify(e) })
  }

  const run = async () => {
    try {
      const { agent, prompt, state, columns } = createOrchestrator({ rows, filename, openaiApiKey, emit })
      await emit({ type: 'plan-start', total: rows.length, columns, testMode: mode === 'test' })

      const result = await agent.stream({ prompt, abortSignal: controller.signal })

      for await (const part of result.fullStream) {
        if (part.type === 'tool-call') {
          await emit({ type: 'tool-call', toolName: part.toolName, args: part.input })
        }
        else if (part.type === 'tool-result') {
          await emit({ type: 'tool-result', toolName: part.toolName, result: part.output })
        }
        else if (part.type === 'tool-error') {
          // The agent sees the error too and can try again.
          console.error(`[run] tool ${part.toolName} failed:`, part.error)
          await emit({ type: 'log', message: `Tool ${part.toolName} failed` })
        }
        else if (part.type === 'error') {
          throw part.error
        }
      }
      if (controller.signal.aborted) return

      if (state.aborted) {
        await emit({ type: 'plan-done', sent: 0, failed: 0, skipped: 0, aborted: true, abortReason: state.abortReason })
        return
      }

      const resend = new Resend(apiKey)
      const { stopReason, ...counts } = await sendRejections({
        rows,
        emailColumn,
        nameColumn: state.nameColumn,
        roleColumn: state.roleColumn,
        fromEmail,
        testTo: mode === 'test' ? testTo : undefined,
        send: (email, options) => resend.emails.send(email, options),
        log: useStorage('deliveries'),
        abortSignal: controller.signal,
        emit,
      })

      await emit({ type: 'plan-done', ...counts, aborted: stopReason !== undefined, abortReason: stopReason })
    }
    catch (cause) {
      if (!controller.signal.aborted) {
        console.error('[run] failed:', cause)
        await emit({ type: 'error', error: 'The run failed. See the server log.' })
      }
    }
    finally {
      await stream.close()
    }
  }

  void run()

  return stream.send()
})
