import type { AIMessage, BaseMessage } from '@langchain/core/messages'
import { tool, type StructuredToolInterface, type ToolRuntime } from '@langchain/core/tools'
import { END } from '@langchain/langgraph'
import { ChatOpenAI, type ChatOpenAICallOptions } from '@langchain/openai'
import { toJsonSchema } from '@valibot/to-json-schema'
import * as v from 'valibot'

/** Extra attempts for one model reply, after a network error, a 5xx or an answer that is not JSON. */
const MAX_RETRIES = 2

/** Adapts a Valibot schema to a LangChain tool. Errors go back to the model, which can try again. */
export function valibotTool<TSchema extends v.GenericSchema>(
  fields: { name: string, description: string, schema: TSchema },
  execute: (input: v.InferOutput<TSchema>, runtime: ToolRuntime) => unknown,
): StructuredToolInterface {
  return tool(
    async (input: unknown, runtime: ToolRuntime) => execute(v.parse(fields.schema, input), runtime),
    { ...fields, schema: toJsonSchema(fields.schema) },
  )
}

/** Graph node that asks the model for its next step. */
export function createModelNode(opts: {
  openaiApiKey: string
  instructions: string
  tools: StructuredToolInterface[]
  responseFormat?: ChatOpenAICallOptions['response_format']
}) {
  const model = new ChatOpenAI({
    model: 'gpt-6-luna',
    apiKey: opts.openaiApiKey,
    maxRetries: MAX_RETRIES,
    useResponsesApi: true,
    // Sends store: false. Files contain candidate data, so do not let OpenAI store the responses.
    zdrEnabled: true,
  }).bindTools(opts.tools, {
    // Nothing is stored, so the model's reasoning has to travel with the conversation.
    include: ['reasoning.encrypted_content'],
    response_format: opts.responseFormat,
  })

  return async ({ messages }: { messages: BaseMessage[] }, config: { signal?: AbortSignal }) => {
    const reply = await model.invoke([{ role: 'system', content: opts.instructions }, ...messages], config)
    // These are not in tool_calls, so the graph would end here as if the model had finished.
    if (reply.invalid_tool_calls?.length) throw new Error('The model sent malformed tool arguments')
    // A refusal or a cut-off reply also has no tool calls, so it would look like a finished run too.
    const finish = reply.response_metadata.normalized_finish_reason
    if (finish !== 'stop' && finish !== 'tool_call') throw new Error(`The model did not complete its reply (${finish})`)
    return { messages: [reply] }
  }
}

/**
 * Edge after the tools node: ends the run once the model has replied maxSteps times.
 * Failed requests are not counted: each step can take up to 1 + MAX_RETRIES requests to OpenAI.
 */
export function limitAgentSteps(maxSteps: number) {
  return ({ messages }: { messages: BaseMessage[] }) =>
    messages.filter(message => message.type === 'ai').length < maxSteps ? 'agent' : END
}

/** LangGraph throws at its own limit. This keeps it above ours: each agent step is followed by a tools step. */
export const recursionLimitFor = (maxSteps: number) => maxSteps * 2 + 1

export function toolCallsOf(message: BaseMessage) {
  return message.type === 'ai' ? (message as AIMessage).tool_calls ?? [] : []
}
