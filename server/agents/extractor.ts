import { google } from '@ai-sdk/google'
import { valibotSchema } from '@ai-sdk/valibot'
import { Output, ToolLoopAgent, stepCountIs } from 'ai'
import * as v from 'valibot'

export const ExtractedDocument = v.object({
  summary: v.string(),
  documentType: v.string(),
  fieldsJson: v.string(),
  rowsJson: v.optional(v.string()),
  tags: v.optional(v.array(v.string())),
})

export const extractorAgent = new ToolLoopAgent({
  model: google('gemini-2.5-flash'),
  instructions:
    'You extract structured data from user-uploaded files (txt, csv, xlsx).\n'
    + 'Rules:\n'
    + '- summary: 1-2 sentence description of what the file contains.\n'
    + '- documentType: short label like "invoice", "employee roster", "inventory", "free-form notes".\n'
    + '- fieldsJson: a JSON string of an object {"key":"value", ...} containing top-level extracted facts '
    + '(totals, sheet names, key dates, named entities). Use "{}" only if nothing fits.\n'
    + '- rowsJson: REQUIRED for csv/xlsx input. A JSON string of an array of row objects with the '
    + 'original column names as keys. Copy values verbatim — do not invent, drop, or summarize. '
    + 'Omit this property for free-form txt files.\n'
    + '- tags: 3-7 short topical tags.\n'
    + 'Never fabricate values that are not present in the input.',
  output: Output.object({ schema: valibotSchema(ExtractedDocument) }),
  stopWhen: stepCountIs(5),
  tools: {},
})
