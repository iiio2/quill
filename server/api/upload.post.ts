import type { MultiPartData } from 'h3'
import * as v from 'valibot'
import { runExtractor, type ExtractorInput } from '../agents/extractor'
import type { ParsedFile } from '../utils/parse-file'

const MAX_BYTES = 10 * 1024 * 1024

const KindSchema = v.picklist(['txt', 'csv', 'xlsx'])
type Kind = v.InferOutput<typeof KindSchema>

function pickSingleFile(parts: MultiPartData[] | undefined) {
  const files = (parts ?? []).filter(p => p.filename && p.data)
  if (files.length === 0) {
    throw createError({ statusCode: 400, statusMessage: 'file is required' })
  }
  if (files.length > 1) {
    throw createError({ statusCode: 400, statusMessage: 'exactly one file is required' })
  }
  const file = files[0]!
  if (!file.filename) {
    throw createError({ statusCode: 400, statusMessage: 'filename is required' })
  }
  if (file.data.byteLength > MAX_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'file too large (max 10 MB)' })
  }
  return file as MultiPartData & { filename: string }
}

function detectKind(file: { filename: string }): Kind {
  const ext = file.filename.toLowerCase().split('.').pop() ?? ''
  if (ext === 'txt') return 'txt'
  if (ext === 'csv' || ext === 'tsv') return 'csv'
  if (ext === 'xlsx' || ext === 'xls') return 'xlsx'
  throw createError({ statusCode: 415, statusMessage: `unsupported file type: .${ext}` })
}

function toExtractorInput(filename: string, parsed: ParsedFile): ExtractorInput {
  if (parsed.kind === 'txt') return { kind: 'txt', filename, text: parsed.text }
  if (parsed.kind === 'csv') return { kind: 'csv', filename, fields: parsed.fields, rows: parsed.rows }
  return { kind: 'xlsx', filename, sheets: parsed.sheets }
}

/** What the user can pick recipients from, one entry per visible sheet that has rows. */
function toSheets(filename: string, parsed: ParsedFile) {
  if (parsed.kind === 'txt') return undefined
  if (parsed.kind === 'csv') return [{ name: filename, rows: parsed.rows, truncated: parsed.meta.truncated }]
  return parsed.sheets.filter(s => s.rows.length > 0)
}

export default defineEventHandler(async (event) => {
  rateLimit(event, 'upload', 30, 10 * 60_000)
  assertBodySize(event, MAX_REQUEST_BYTES)
  const config = useRuntimeConfig(event)
  if (!config.openaiApiKey) throw createError({ statusCode: 500, statusMessage: 'NUXT_OPENAI_API_KEY is not set' })

  // Closing the page or removing the file drops the connection, which ends the extraction.
  const controller = new AbortController()
  event.node.res.on('close', () => controller.abort())

  const parts = await readMultipartFormData(event)
  const file = pickSingleFile(parts)
  const kind = detectKind(file)

  const parsed: ParsedFile
    = kind === 'txt' ? parseTxt(file.data)
      : kind === 'csv' ? parseCsv(file.data)
        : parseXlsx(file.data)

  try {
    const input = toExtractorInput(file.filename, parsed)
    const output = await runExtractor(input, config.openaiApiKey, controller.signal)
    return {
      filename: file.filename,
      kind,
      parseMeta: parsed.meta,
      sendMode: resolveSendMode(config),
      structured: {
        summary: output.summary,
        documentType: output.documentType,
        fields: safeJsonParse(output.fieldsJson, {}),
        // The parsed file itself, never a copy written by the model: these rows get emailed.
        sheets: toSheets(file.filename, parsed),
        tags: output.tags,
      },
    }
  }
  catch (cause) {
    if (!controller.signal.aborted) console.error('[upload] extraction failed:', cause)
    throw createError({ statusCode: 502, statusMessage: 'extraction failed, see the server log' })
  }
})

function safeJsonParse<T>(raw: string, fallback: T): T {
  try {
    return JSON.parse(raw) as T
  }
  catch {
    return fallback
  }
}
