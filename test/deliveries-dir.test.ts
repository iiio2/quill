// @vitest-environment node
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { deliveryKey } from '../server/utils/delivery'
import { resolveDeliveriesDir } from '../server/utils/deliveries-dir'

let root: string
let deliveriesDir: string
let defaultDir: string
let warn: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'quill-'))
  deliveriesDir = join(root, 'new')
  defaultDir = join(root, 'old')
  mkdirSync(deliveriesDir)
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

const live = (dir: string, isDev = false) =>
  resolveDeliveriesDir({ liveSending: true, resendTestTo: '', deliveriesDir: dir }, { isDev, defaultDir })

function addRecord(dir: string, email = 'ann@x.com') {
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, deliveryKey({ Email: email }, email)), '{}')
}

describe('live sending', () => {
  it('needs an absolute path in production', () => {
    expect(() => live('')).toThrow(/needs NUXT_DELIVERIES_DIR/)
    expect(() => live('./new')).toThrow(/absolute/)
    expect(live('', true)).toBe(defaultDir)
  })

  it('points to the old records when no folder is set', () => {
    addRecord(defaultDir)
    expect(() => live('')).toThrow(defaultDir)
  })

  it('rejects a missing folder without creating it, and a file', () => {
    const missing = join(root, 'typo')
    expect(() => live(missing)).toThrow(/existing folder/)
    expect(existsSync(missing)).toBe(false)
    writeFileSync(join(root, 'file'), '')
    expect(() => live(join(root, 'file'))).toThrow(/existing folder/)
  })

  // Root can write anywhere, so the check cannot fail for it.
  it.skipIf(process.getuid?.() === 0)('rejects a folder it cannot write to', () => {
    chmodSync(deliveriesDir, 0o500)
    expect(() => live(deliveriesDir)).toThrow(/read and write/)
  })

  it('refuses an empty folder while the old one has records', () => {
    addRecord(defaultDir)
    mkdirSync(join(deliveriesDir, 'lost+found'))
    expect(() => live(deliveriesDir)).toThrow(/Copy the missing files/)
    addRecord(deliveriesDir)
    expect(live(deliveriesDir)).toBe(deliveriesDir)
    expect(warn).not.toHaveBeenCalled()
  })

  it('refuses a folder that is missing some of the old records', () => {
    addRecord(defaultDir)
    addRecord(defaultDir, 'bob@x.com')
    addRecord(deliveriesDir)
    expect(() => live(deliveriesDir)).toThrow(/1 of the 2 records/)
    addRecord(deliveriesDir, 'bob@x.com')
    // Sent after the move, so the old folder does not have it.
    addRecord(deliveriesDir, 'cat@x.com')
    expect(live(deliveriesDir)).toBe(deliveriesDir)
  })

  it('accepts the old folder itself', () => {
    addRecord(defaultDir)
    expect(live(defaultDir)).toBe(defaultDir)
    expect(warn).not.toHaveBeenCalled()
  })

  it('warns when there are no records anywhere', () => {
    expect(live(deliveriesDir)).toBe(deliveriesDir)
    expect(warn).toHaveBeenCalledOnce()
  })
})

it('does not check the folder when nothing is recorded', () => {
  const resolveTest = (dir: string) =>
    resolveDeliveriesDir({ liveSending: false, resendTestTo: 'me@x.com', deliveriesDir: dir }, { defaultDir })
  expect(resolveTest('')).toBe(defaultDir)
  expect(resolveTest('/does/not/exist')).toBe('/does/not/exist')
})
