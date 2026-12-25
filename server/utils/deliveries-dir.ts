import { accessSync, constants, readdirSync, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { resolveSendMode } from './sending'

/** Used in development and test mode. Earlier versions also used it for live sending. */
const DEFAULT_DIR = './.data/deliveries'
/** Files are named by deliveryKey(). Anything else, such as lost+found, is not a record. */
const RECORD_NAME = /^[0-9a-f]{64}$/

function listRecords(dir: string): string[] {
  try {
    return readdirSync(dir).filter(name => RECORD_NAME.test(name))
  }
  catch (cause) {
    if ((cause as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw cause
  }
}

/** The driver would create a missing folder, which hides a typo or a disk that is not mounted. */
function assertUsableDir(dir: string) {
  try {
    if (!statSync(dir).isDirectory()) throw new Error('not a folder')
    accessSync(dir, constants.R_OK | constants.W_OK | constants.X_OK)
  }
  catch (cause) {
    throw new Error(`NUXT_DELIVERIES_DIR must be an existing folder the server can read and write: ${dir}`, { cause })
  }
}

/**
 * Folder that records who was already emailed. An empty record means emailing people twice,
 * so with live sending on, anything that suggests the wrong folder stops the server.
 */
export function resolveDeliveriesDir(
  config: { liveSending: unknown, resendTestTo: string, deliveriesDir: string },
  { isDev = false, defaultDir = DEFAULT_DIR } = {},
): string {
  const dir = config.deliveriesDir
  const isLive = resolveSendMode(config) === 'live'
  const oldDir = resolve(defaultDir)

  if (!dir) {
    if (isDev || !isLive) return defaultDir
    const hint = listRecords(oldDir).length ? `. Records already exist in ${oldDir}: use that folder or copy its files` : ''
    throw new Error(`Live sending needs NUXT_DELIVERIES_DIR: an absolute path to a folder that survives deploys${hint}`)
  }
  if (!isAbsolute(dir)) throw new Error('NUXT_DELIVERIES_DIR must be an absolute path')
  if (!isLive) return dir

  assertUsableDir(dir)
  const records = new Set(listRecords(dir))
  const oldRecords = listRecords(oldDir)
  // Compares every name, because a copy that was interrupted leaves only some of them.
  const missing = oldRecords.filter(name => !records.has(name))
  if (missing.length) {
    throw new Error(`NUXT_DELIVERIES_DIR (${dir}) is missing ${missing.length} of the ${oldRecords.length} records in `
      + `${oldDir}. Copy the missing files over so nobody is emailed twice, or move the old folder away if you do not need them`)
  }
  if (!records.size) {
    // Normal on first use, but a disk that is not mounted looks the same.
    console.warn(`[deliveries] ${dir} has no records, so nobody counts as already emailed. If you have sent emails before, `
      + 'stop the server and check that this is the right folder and its disk is mounted')
  }
  return dir
}
