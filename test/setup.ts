import { vi } from 'vitest'
import { labelColumns, redactRow, redactText, redactValue } from '../server/utils/redact'
import { buildRejectionEmail } from '../server/utils/rejection-email'
import { MAX_ROWS } from '../server/utils/sending'

// Nitro auto-imports these at build time; plain Vitest does not.
vi.stubGlobal('createError', (input: { statusCode: number, statusMessage: string }) =>
  Object.assign(new Error(input.statusMessage), input))
vi.stubGlobal('getRequestHeader', (event: { headers: Record<string, string> }, name: string) => event.headers[name])
vi.stubGlobal('setResponseHeader', () => {})
vi.stubGlobal('buildRejectionEmail', buildRejectionEmail)
vi.stubGlobal('MAX_ROWS', MAX_ROWS)
vi.stubGlobal('labelColumns', labelColumns)
vi.stubGlobal('redactRow', redactRow)
vi.stubGlobal('redactText', redactText)
vi.stubGlobal('redactValue', redactValue)
