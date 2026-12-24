import { createHash, timingSafeEqual } from 'node:crypto'
import type { H3Event } from 'h3'

export const MIN_PASSWORD_LENGTH = 16

/** Compares fixed-length digests so neither content nor length leaks through timing. */
function safeEqual(a: string, b: string): boolean {
  const digest = (value: string) => createHash('sha256').update(value).digest()
  return timingSafeEqual(digest(a), digest(b))
}

export function checkBasicAuth(header: string, user: string, password: string): boolean {
  const encoded = /^Basic ([A-Za-z0-9+/=]+)$/i.exec(header)?.[1]
  if (!encoded) return false
  const decoded = Buffer.from(encoded, 'base64').toString('utf-8')
  const separator = decoded.indexOf(':')
  if (separator < 0) return false
  const userOk = safeEqual(decoded.slice(0, separator), user)
  const passwordOk = safeEqual(decoded.slice(separator + 1), password)
  return userOk && passwordOk
}

/**
 * True unless a browser tells us the request came from another site.
 * Non-browser clients send neither header; they still need credentials.
 */
export function isSameOrigin(event: H3Event): boolean {
  const site = getRequestHeader(event, 'sec-fetch-site')
  if (site) return site === 'same-origin'

  const origin = getRequestHeader(event, 'origin')
  if (!origin) return true
  try {
    return new URL(origin).host === getRequestHeader(event, 'host')
  }
  catch {
    return false
  }
}

/**
 * The connecting address, or the entry our own proxy appended to X-Forwarded-For.
 * Earlier entries in that header are supplied by the client and can be forged.
 */
export function clientIp(event: H3Event, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = getRequestHeader(event, 'x-forwarded-for')?.split(',').pop()?.trim()
    if (forwarded) return forwarded
  }
  return event.node.req.socket?.remoteAddress ?? 'unknown'
}

/**
 * Rejects oversized bodies before they are buffered. Node never reads past the
 * declared Content-Length, so requiring the header is enough to bound memory.
 */
export function assertBodySize(event: H3Event, maxBytes: number) {
  const length = getRequestHeader(event, 'content-length')
  if (!length || !/^\d+$/.test(length)) {
    throw createError({ statusCode: 411, statusMessage: 'Content-Length is required' })
  }
  if (Number(length) > maxBytes) {
    throw createError({ statusCode: 413, statusMessage: 'request too large' })
  }
}

interface Bucket {
  count: number
  resetAt: number
}

const buckets = new Map<string, Bucket>()
const MAX_BUCKETS = 10_000

function currentBucket(key: string, windowMs: number): Bucket {
  const now = Date.now()
  const existing = buckets.get(key)
  if (existing && existing.resetAt > now) return existing

  if (buckets.size >= MAX_BUCKETS) {
    for (const [k, b] of buckets) if (b.resetAt <= now) buckets.delete(k)
    // Still full of live entries: drop the oldest rather than grow without bound.
    if (buckets.size >= MAX_BUCKETS) buckets.delete(buckets.keys().next().value!)
  }
  const bucket = { count: 0, resetAt: now + windowMs }
  buckets.delete(key)
  buckets.set(key, bucket)
  return bucket
}

/** Fixed-window limiter, in memory: each server process counts separately. */
export function assertUnderLimit(event: H3Event, key: string, limit: number, windowMs: number) {
  const bucket = currentBucket(key, windowMs)
  if (bucket.count >= limit) {
    setResponseHeader(event, 'Retry-After', Math.ceil((bucket.resetAt - Date.now()) / 1000))
    throw createError({ statusCode: 429, statusMessage: 'too many requests, try again later' })
  }
}

export function countHit(key: string, windowMs: number) {
  currentBucket(key, windowMs).count++
}

/** Call from the handler itself, so no spelling of the URL can avoid it. */
export function rateLimit(event: H3Event, key: string, limit: number, windowMs: number) {
  assertUnderLimit(event, key, limit, windowMs)
  countHit(key, windowMs)
}
