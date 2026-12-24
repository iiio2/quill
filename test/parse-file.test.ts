import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { parseCsv, parseXlsx } from '../server/utils/parse-file'

function workbook(sheets: { name: string, rows: Record<string, unknown>[], hidden?: 0 | 1 | 2 }[]): Buffer {
  const wb = XLSX.utils.book_new()
  for (const s of sheets) XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(s.rows), s.name)
  wb.Workbook = { Sheets: sheets.map(s => ({ Hidden: s.hidden ?? 0 })) }
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true })
}

const people = (n: number) => Array.from({ length: n }, (_, i) => ({ Email: `p${i}@x.com` }))

describe('parseCsv', () => {
  const parse = (text: string) => parseCsv(Buffer.from(text))

  it('reads a file with a single column', () => {
    expect(parse('Email\na@x.com\nb@x.com\n').rows).toEqual([{ Email: 'a@x.com' }, { Email: 'b@x.com' }])
  })

  it('ignores blank lines', () => {
    expect(parse('Name,Email\nAnn,a@x.com\n,\n\n').rows).toHaveLength(1)
  })

  it.each([
    ['a missing field', 'Name,Email,Manager\nAnn,a@x.com,m@x.com\nBob,m@x.com\n', /data row 2/],
    ['an extra field', 'Name,Email\nAnn,a@x.com,m@x.com\n', /data row 1/],
    ['an unclosed quote', 'Name,Email\nAnn,"a@x.com\nBob,b@x.com\n', /malformed/],
  ])('rejects %s', (_case, text, message) => {
    expect(() => parse(text)).toThrow(message)
  })

  it('cuts long files and says so', () => {
    const parsed = parse(`Name,Email\n${'Ann,a@x.com\n'.repeat(501)}`)
    expect(parsed.rows).toHaveLength(500)
    expect(parsed.meta).toMatchObject({ rowCount: 501, truncated: true })
  })
})

describe('parseXlsx', () => {
  it('leaves out hidden and very hidden sheets', () => {
    const parsed = parseXlsx(workbook([
      { name: 'Rejected', rows: people(2) },
      { name: 'Accepted', rows: people(3), hidden: 1 },
      { name: 'Internal', rows: people(4), hidden: 2 },
    ]))
    expect(parsed.sheets.map(s => s.name)).toEqual(['Rejected'])
    expect(parsed.meta).toMatchObject({ rowCount: 2, sheetCount: 1, hiddenSheetCount: 2 })
  })

  it('limits each sheet separately, so a long first sheet does not remove the next one', () => {
    const { sheets } = parseXlsx(workbook([{ name: 'All', rows: people(501) }, { name: 'Rejected', rows: people(2) }]))
    expect(sheets.map(s => [s.rows.length, s.truncated])).toEqual([[500, true], [2, false]])
  })

  it('reports truncation when it stops reading before the end of the sheet', () => {
    const rows = [...people(1), ...Array.from({ length: 5_100 }, () => ({ Email: null })), ...people(1)]
    expect(parseXlsx(workbook([{ name: 'S', rows }])).sheets[0]!.truncated).toBe(true)
  })

  it('refuses a workbook that unpacks to a huge size', () => {
    const file = workbook([{ name: 'S', rows: people(1) }])
    const entry = file.indexOf(Buffer.from([0x50, 0x4B, 0x01, 0x02]))
    file.writeUInt32LE(1_000_000_000, entry + 24)
    expect(() => parseXlsx(file)).toThrow(/too large/)
  })
})
