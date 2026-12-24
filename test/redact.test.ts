import { describe, expect, it } from 'vitest'
import { labelColumns, redactRow, redactText } from '../server/utils/redact'

describe('redactText', () => {
  it.each([
    ['2024-01-05 555-123-4567', '2024-01-05 [phone]'],
    ['2024-01-05 +1 (555) 123-4567', '2024-01-05 [phone]'],
    ['555-123-4567 2024-01-05', '[phone]'],
    ['1234-56-7890', '[phone]'],
    ['call_5551234567.csv', 'call_[phone].csv'],
    ['jane.doe@example.com', '[email]@example.com'],
  ])('masks %s', (input, expected) => {
    expect(redactText(input)).toBe(expected)
  })

  it.each(['2024-01-05', '2024-01-05T10:30:00Z', '2024-01-05 2024-02-06', 'Room 101'])('keeps %s', (input) => {
    expect(redactText(input)).toBe(input)
  })

  it('handles very long runs of dates', () => {
    const input = '2024-01-05 '.repeat(20_000)
    expect(redactText(input)).toBe(input)
  })
})

describe('column labels', () => {
  it('masks personal details in column names and keeps labels unique', () => {
    const labels = labelColumns(['Name', 'ann@x.com', 'bob@x.com', '+1 555 123 4567'])
    expect(Array.from(labels.values())).toEqual(['Name', '[email]@x.com', '[email]@x.com (2)', '[phone]'])
  })

  it('uses the labels as row keys', () => {
    const labels = labelColumns(['ann@x.com'])
    expect(redactRow({ 'ann@x.com': 'bob@x.com' }, labels)).toEqual({ '[email]@x.com': '[email]@x.com' })
  })
})
