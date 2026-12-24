import { describe, expect, it } from 'vitest'
import type { H3Event } from 'h3'
import { assertUnderLimit, checkBasicAuth, countHit, isSameOrigin } from '../server/utils/security'
import { resolveSendMode } from '../server/utils/sending'

const basic = (value: string) => `Basic ${Buffer.from(value).toString('base64')}`
const withHeaders = (headers: Record<string, string>) => ({ headers }) as unknown as H3Event

describe('checkBasicAuth', () => {
  const check = (header: string) => checkBasicAuth(header, 'admin', 'pass:with:colons')

  it('accepts the right login, including colons in the password', () => {
    expect(check(basic('admin:pass:with:colons'))).toBe(true)
  })

  it.each([basic('admin:wrong'), basic('other:pass:with:colons'), basic('admin'), 'Bearer abc', ''])('rejects %s', (header) => {
    expect(check(header)).toBe(false)
  })
})

describe('isSameOrigin', () => {
  it.each([
    [{ 'sec-fetch-site': 'same-origin' }, true],
    [{ 'sec-fetch-site': 'cross-site' }, false],
    [{ origin: 'https://quill.test', host: 'quill.test' }, true],
    [{ origin: 'https://evil.test', host: 'quill.test' }, false],
    [{ origin: 'null', host: 'quill.test' }, false],
  ])('%o → %s', (headers, expected) => {
    expect(isSameOrigin(withHeaders(headers as Record<string, string>))).toBe(expected)
  })
})

it('blocks once the limit is reached', () => {
  const event = withHeaders({})
  countHit('test', 60_000)
  expect(() => assertUnderLimit(event, 'test', 2, 60_000)).not.toThrow()
  countHit('test', 60_000)
  expect(() => assertUnderLimit(event, 'test', 2, 60_000)).toThrow(/too many/)
})

it('only sends to real recipients when live sending is explicitly on', () => {
  expect(resolveSendMode({ liveSending: 'true', resendTestTo: '' })).toBe('live')
  expect(resolveSendMode({ liveSending: '1', resendTestTo: 'me@x.com' })).toBe('test')
  expect(resolveSendMode({ liveSending: false, resendTestTo: '' })).toBe('disabled')
})
