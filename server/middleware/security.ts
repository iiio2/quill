const FAILED_LOGIN_LIMIT = { limit: 20, windowMs: 60_000 }

export default defineEventHandler((event) => {
  const config = useRuntimeConfig(event)

  // Stops another site from framing the app and tricking someone into clicking "send".
  setResponseHeader(event, 'X-Frame-Options', 'SAMEORIGIN')
  setResponseHeader(event, 'Content-Security-Policy', 'frame-ancestors \'self\'')

  // Runtime config turns numeric-looking env values into numbers.
  const user = String(config.authUser)
  const password = String(config.authPassword)
  if (!user || password.length < MIN_PASSWORD_LENGTH) {
    throw createError({
      statusCode: 503,
      statusMessage: `Set NUXT_AUTH_PASSWORD (at least ${MIN_PASSWORD_LENGTH} characters) to use this app`,
    })
  }

  const failKey = `login:${clientIp(event, Boolean(config.trustProxy))}`
  const authorization = getRequestHeader(event, 'authorization')
  if (authorization) {
    assertUnderLimit(event, failKey, FAILED_LOGIN_LIMIT.limit, FAILED_LOGIN_LIMIT.windowMs)
  }
  if (!authorization || !checkBasicAuth(authorization, user, password)) {
    if (authorization) countHit(failKey, FAILED_LOGIN_LIMIT.windowMs)
    setResponseHeader(event, 'WWW-Authenticate', 'Basic realm="Quill", charset="UTF-8"')
    throw createError({ statusCode: 401, statusMessage: 'authentication required' })
  }

  // Every path, not just /api: encoded URLs like /%61pi/run still reach the API handlers.
  if (!['GET', 'HEAD'].includes(event.method) && !isSameOrigin(event)) {
    throw createError({ statusCode: 403, statusMessage: 'cross-site request blocked' })
  }
})
