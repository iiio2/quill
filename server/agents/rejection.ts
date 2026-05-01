import { google } from '@ai-sdk/google'
import { valibotSchema } from '@ai-sdk/valibot'
import { Output, ToolLoopAgent, stepCountIs } from 'ai'
import * as v from 'valibot'

export const RejectionEmail = v.object({
  subject: v.string(),
  body: v.string(),
})

export const rejectionAgent = new ToolLoopAgent({
  model: google('gemini-2.5-flash'),
  instructions:
    'You write brief, respectful interview rejection emails on behalf of a hiring team.\n'
    + 'Rules:\n'
    + '- 4-6 sentences total in the body.\n'
    + '- Warm and human, never templated-sounding. Avoid clichés like "tough decision" or "many strong candidates".\n'
    + '- Address the candidate by their first name if a name is provided. If not, open with "Hi there,".\n'
    + '- Mention the specific role only if the role is provided. Do not invent details about interviews, feedback, or interactions you were not given.\n'
    + '- Close with sincere well-wishes for their search and a single-line signature: "The Hiring Team".\n'
    + '- Plain text only. No markdown, no salutation pleasantries beyond the opener.\n'
    + '- subject: short, neutral. Example: "Update on your application" or "Update on your <role> application".',
  output: Output.object({ schema: valibotSchema(RejectionEmail) }),
  stopWhen: stepCountIs(2),
  tools: {},
})
