export const MAX_ROWS = 500
/** 10 MB file plus room for multipart or JSON overhead. */
export const MAX_REQUEST_BYTES = 11 * 1024 * 1024

export type SendMode = 'live' | 'test' | 'disabled'

/** Real recipients are only used when NUXT_LIVE_SENDING is explicitly "true". */
export function resolveSendMode(config: { liveSending: unknown, resendTestTo: string }): SendMode {
  if (config.liveSending === true || config.liveSending === 'true') return 'live'
  return config.resendTestTo ? 'test' : 'disabled'
}
