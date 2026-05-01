import type { MultiPartData } from 'h3'
import Papa from 'papaparse'
import * as v from 'valibot'
import * as XLSX from 'xlsx'
import { extractorAgent } from '../agents/extractor'

const MAX_BYTES = 10 * 1024 * 1024
const MAX_TXT_CHARS = 200_000
const MAX_ROWS = 500

const KindSchema = v.picklist(['txt', 'csv', 'xlsx'])
type Kind = v.InferOutput<typeof KindSchema>

const ParseMetaSchema = v.object({
  bytes: v.number(),
  rowCount: v.optional(v.number()),
  sheetCount: v.optional(v.number()),
  truncated: v.boolean(),
})
type ParseMeta = v.InferOutput<typeof ParseMetaSchema>

const RowSchema = v.record(v.string(), v.unknown())

const ParsedTxtSchema = v.object({
  kind: v.literal('txt'),
  text: v.string(),
  meta: ParseMetaSchema,
})

const ParsedCsvSchema = v.object({
  kind: v.literal('csv'),
  fields: v.array(v.string()),
  rows: v.array(RowSchema),
  meta: ParseMetaSchema,
})

const ParsedXlsxSchema = v.object({
  kind: v.literal('xlsx'),
  sheets: v.array(v.object({ name: v.string(), rows: v.array(RowSchema) })),
  meta: ParseMetaSchema,
})

const ParsedSchema = v.variant('kind', [ParsedTxtSchema, ParsedCsvSchema, ParsedXlsxSchema])

type ParsedTxt = v.InferOutput<typeof ParsedTxtSchema>
type ParsedCsv = v.InferOutput<typeof ParsedCsvSchema>
type ParsedXlsx = v.InferOutput<typeof ParsedXlsxSchema>
type Parsed = v.InferOutput<typeof ParsedSchema>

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

function parseTxt(buffer: Buffer): ParsedTxt {
  const raw = buffer.toString('utf-8')
  const truncated = raw.length > MAX_TXT_CHARS
  const text = truncated ? raw.slice(0, MAX_TXT_CHARS) : raw
  return {
    kind: 'txt',
    text,
    meta: { bytes: buffer.byteLength, truncated },
  }
}

function parseCsv(buffer: Buffer): ParsedCsv {
  const text = buffer.toString('utf-8').replace(/^﻿/, '')
  const result = Papa.parse<Record<string, unknown>>(text, {
    header: true,
    skipEmptyLines: true,
  })
  if (result.errors.length > 0 && result.data.length === 0) {
    throw createError({
      statusCode: 422,
      statusMessage: `failed to parse csv: ${result.errors[0]!.message}`,
    })
  }
  const allRows = result.data
  const truncated = allRows.length > MAX_ROWS
  const rows = truncated ? allRows.slice(0, MAX_ROWS) : allRows
  return {
    kind: 'csv',
    fields: result.meta.fields ?? [],
    rows,
    meta: {
      bytes: buffer.byteLength,
      rowCount: allRows.length,
      truncated,
    },
  }
}

function parseXlsx(buffer: Buffer): ParsedXlsx {
  let workbook: XLSX.WorkBook
  try {
    workbook = XLSX.read(buffer, { type: 'buffer' })
  }
  catch (cause) {
    throw createError({
      statusCode: 422,
      statusMessage: `failed to parse xlsx: ${(cause as Error).message}`,
    })
  }
  const sheets: ParsedXlsx['sheets'] = []
  let totalRows = 0
  let truncated = false
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name]!
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null })
    totalRows += rows.length
    const remaining = MAX_ROWS - sheets.reduce((n, s) => n + s.rows.length, 0)
    if (rows.length > remaining) {
      sheets.push({ name, rows: rows.slice(0, Math.max(0, remaining)) })
      truncated = true
      break
    }
    sheets.push({ name, rows })
  }
  return {
    kind: 'xlsx',
    sheets,
    meta: {
      bytes: buffer.byteLength,
      rowCount: totalRows,
      sheetCount: workbook.SheetNames.length,
      truncated,
    },
  }
}

function buildPrompt(filename: string, parsed: Parsed): string {
  const header = `File: ${filename} (${parsed.kind})`
  if (parsed.kind === 'txt') {
    return `${header}\n\nContent:\n${parsed.text}`
  }
  if (parsed.kind === 'csv') {
    return `${header}\nColumns: ${JSON.stringify(parsed.fields)}\n\nRows (JSON):\n${JSON.stringify(parsed.rows)}`
  }
  return `${header}\nSheets: ${parsed.sheets.map(s => s.name).join(', ')}\n\nData (JSON):\n${JSON.stringify(parsed.sheets)}`
}

export default defineEventHandler(async (event) => {
  const parts = await readMultipartFormData(event)
  const file = pickSingleFile(parts)
  const kind = detectKind(file)

  const parsed: Parsed
    = kind === 'txt' ? parseTxt(file.data)
      : kind === 'csv' ? parseCsv(file.data)
        : parseXlsx(file.data)

  try {
    const { output } = await extractorAgent.generate({
      prompt: buildPrompt(file.filename, parsed),
    })
    return {
      filename: file.filename,
      kind,
      parseMeta: parsed.meta,
      structured: {
        summary: output.summary,
        documentType: output.documentType,
        fields: safeJsonParse(output.fieldsJson, {}),
        rows: output.rowsJson ? safeJsonParse(output.rowsJson, []) : undefined,
        tags: output.tags,
      },
    }
  }
  catch (cause) {
    throw createError({
      statusCode: 502,
      statusMessage: `extraction failed: ${(cause as Error).message}`,
    })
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
