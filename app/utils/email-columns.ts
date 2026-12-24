type Row = Record<string, unknown>

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/i

export function columnsOf(rows: Row[]): string[] {
  return Array.from(new Set(rows.flatMap(row => Object.keys(row))))
}

export function countEmails(rows: Row[], column: string): number {
  return rows.filter((row) => {
    const value = row[column]
    return typeof value === 'string' && EMAIL_RE.test(value.trim())
  }).length
}

export function findEmailColumns(rows: Row[]): string[] {
  return columnsOf(rows).filter(column => countEmails(rows, column) > 0)
}

/** Only preselects when there is nothing to confuse it with, e.g. "Recruiter" and "Applicant". */
export function defaultEmailColumn(rows: Row[]): string {
  const columns = findEmailColumns(rows)
  return columns.length === 1 ? columns[0]! : ''
}
