import { google } from '@ai-sdk/google'
import { generateText } from 'ai'

export default defineEventHandler(async (event) => {
  const { prompt } = await readBody<{ prompt: string }>(event)

  if (!prompt) {
    throw createError({
      statusCode: 400,
      statusMessage: 'prompt is required',
    })
  }

  const { text } = await generateText({
    model: google('gemini-2.5-flash'),
    prompt,
  })

  return { text }
})
