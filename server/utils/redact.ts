const EMAILS = /[^\s@<>,;:"']+@([^\s@<>,;:"']+\.[^\s@<>,;:"']+)/g
/** A date is matched first and kept, so it cannot shield a phone number that follows it. */
const DATE_OR_PHONE = /(?<!\d)((?:19|20)\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01]))(?!\d)|\+?\d[\d\s().-]{7,}\d/g
const MAX_VALUE_CHARS = 300

/** Hides email addresses and phone numbers before text is sent to the model. */
export function redactText(text: string): string {
  return text
    .replace(EMAILS, '[email]@$1')
    .replace(DATE_OR_PHONE, (_match, date?: string) => date ?? '[phone]')
}

export function redactValue(value: unknown): unknown {
  if (value === null || value === undefined || typeof value === 'boolean') return value
  if (typeof value === 'number') return redactText(String(value)) === String(value) ? value : '[phone]'
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? ''
  return redactText(text).slice(0, MAX_VALUE_CHARS)
}

/**
 * Column names the model may see. A file without a header row has a candidate's details as
 * its column names. Labels stay unique, so the model's choice maps back to one real column.
 */
export function labelColumns(columns: string[]): Map<string, string> {
  const labels = new Map<string, string>()
  const used = new Set<string>()
  for (const column of columns) {
    const base = String(redactValue(column))
    let label = base
    for (let n = 2; used.has(label); n++) label = `${base} (${n})`
    used.add(label)
    labels.set(column, label)
  }
  return labels
}

export function redactRow(row: Record<string, unknown>, labels: Map<string, string>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [labels.get(key) ?? redactValue(key), redactValue(value)]))
}
