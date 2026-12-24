import Papa from 'papaparse'
import * as v from 'valibot'
import * as XLSX from 'xlsx'

const MAX_TXT_CHARS = 200_000
/** Rows read per sheet. Above MAX_ROWS because blank rows are read and then dropped. */
const MAX_SHEET_ROWS = 5_000
const MAX_UNZIPPED_BYTES = 150 * 1024 * 1024

const RowSchema = v.record(v.string(), v.unknown())

const ParseMetaSchema = v.object({
  bytes: v.number(),
  rowCount: v.optional(v.number()),
  sheetCount: v.optional(v.number()),
  hiddenSheetCount: v.optional(v.number()),
  truncated: v.boolean(),
})

const SheetSchema = v.object({
  name: v.string(),
  rows: v.array(RowSchema),
  truncated: v.boolean(),
})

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
  sheets: v.array(SheetSchema),
  meta: ParseMetaSchema,
})

export type ParsedTxt = v.InferOutput<typeof ParsedTxtSchema>
export type ParsedCsv = v.InferOutput<typeof ParsedCsvSchema>
export type ParsedXlsx = v.InferOutput<typeof ParsedXlsxSchema>
export type ParsedFile = ParsedTxt | ParsedCsv | ParsedXlsx

export function parseTxt(buffer: Buffer): ParsedTxt {
  const raw = buffer.toString('utf-8')
  const truncated = raw.length > MAX_TXT_CHARS
  const text = truncated ? raw.slice(0, MAX_TXT_CHARS) : raw
  return {
    kind: 'txt',
    text,
    meta: { bytes: buffer.byteLength, truncated },
  }
}

export function parseCsv(buffer: Buffer): ParsedCsv {
  const text = buffer.toString('utf-8').replace(/^\uFEFF/, '')
  const result = Papa.parse<Record<string, unknown>>(text, {
    header: true,
    skipEmptyLines: 'greedy',
  })
  // A missing or extra field shifts the others, which can put someone else's address in the
  // email column. A file with a single column has no delimiter to detect, and that is fine.
  const problem = result.errors.find(e => e.code !== 'UndetectableDelimiter')
  if (problem) {
    const where = problem.type === 'FieldMismatch' && problem.row !== undefined ? ` (data row ${problem.row + 1})` : ''
    throw createError({ statusCode: 422, statusMessage: `this csv is malformed${where}: ${problem.message}` })
  }
  const allRows = result.data
  const truncated = allRows.length > MAX_ROWS
  return {
    kind: 'csv',
    fields: result.meta.fields ?? [],
    rows: truncated ? allRows.slice(0, MAX_ROWS) : allRows,
    meta: {
      bytes: buffer.byteLength,
      rowCount: allRows.length,
      truncated,
    },
  }
}

/** Total unpacked size a zip declares in its central directory, or 0 if it is not a zip. */
function unzippedBytes(buffer: Buffer): number {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034B50) return 0
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4B, 0x05, 0x06]))
  if (end < 0 || end + 22 > buffer.length) return 0
  let total = 0
  let offset = buffer.readUInt32LE(end + 16)
  while (offset + 46 <= buffer.length && buffer.readUInt32LE(offset) === 0x02014B50) {
    total += buffer.readUInt32LE(offset + 24)
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32)
  }
  return total
}

function parseSheet(name: string, sheet: XLSX.WorkSheet): ParsedXlsx['sheets'][number] {
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null })
  // SheetJS keeps the real range in !fullref when it stops at sheetRows.
  const range = sheet['!fullref'] ?? sheet['!ref']
  const lastRow = range ? XLSX.utils.decode_range(range).e.r + 1 : 0
  return {
    name,
    rows: rows.slice(0, MAX_ROWS),
    truncated: rows.length > MAX_ROWS || lastRow > MAX_SHEET_ROWS,
  }
}

export function parseXlsx(buffer: Buffer): ParsedXlsx {
  if (unzippedBytes(buffer) > MAX_UNZIPPED_BYTES) {
    throw createError({ statusCode: 413, statusMessage: 'this spreadsheet is too large once unpacked' })
  }
  let workbook: XLSX.WorkBook
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', sheetRows: MAX_SHEET_ROWS })
  }
  catch (cause) {
    console.error('[upload] could not parse spreadsheet:', cause)
    throw createError({ statusCode: 422, statusMessage: 'could not read this spreadsheet' })
  }

  // The user cannot see hidden sheets in Excel, so they must never add recipients.
  const hidden = new Set(workbook.Workbook?.Sheets?.filter(s => s.Hidden).map(s => s.name))
  const sheets = workbook.SheetNames
    .filter(name => !hidden.has(name))
    .map(name => parseSheet(name, workbook.Sheets[name]!))
  return {
    kind: 'xlsx',
    sheets,
    meta: {
      bytes: buffer.byteLength,
      rowCount: sheets.reduce((n, s) => n + s.rows.length, 0),
      sheetCount: sheets.length,
      hiddenSheetCount: hidden.size,
      truncated: sheets.some(s => s.truncated),
    },
  }
}
