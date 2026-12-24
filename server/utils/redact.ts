const EMAILS = /[^\s@<>,;:"']+@([^\s@<>,;:"']+\.[^\s@<>,;:"']+)/g
const PHONES = /\+?\d[\d\s().-]{7,}\d/g
const ISO_DATE = /^\d{4}-\d{2}-\d{2}/
const MAX_VALUE_CHARS = 300

/** Hides email addresses and phone numbers before text is sent to the model. */
export function redactText(text: string): string {
  return text
    .replace(EMAILS, '[email]@$1')
    .replace(PHONES, match => (ISO_DATE.test(match) ? match : '[phone]'))
}

export function redactValue(value: unknown): unknown {
  if (value === null || value === undefined || typeof value === 'boolean') return value
  if (typeof value === 'number') return redactText(String(value)) === String(value) ? value : '[phone]'
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? ''
  return redactText(text).slice(0, MAX_VALUE_CHARS)
}

export function redactRow(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, redactValue(value)]))
}
