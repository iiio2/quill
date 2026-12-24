export default defineEventHandler((event) => {
  // Stops another site from framing the app and tricking someone into clicking "send".
  setResponseHeader(event, 'X-Frame-Options', 'SAMEORIGIN')
  setResponseHeader(event, 'Content-Security-Policy', 'frame-ancestors \'self\'')

  // Every path, not just /api: encoded URLs like /%61pi/run still reach the API handlers.
  if (!['GET', 'HEAD'].includes(event.method) && !isSameOrigin(event)) {
    throw createError({ statusCode: 403, statusMessage: 'cross-site request blocked' })
  }
})
