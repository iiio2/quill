const MAX_NAME = 60
const MAX_ROLE = 80

/** Something a mail client would turn into a link, e.g. "evil.com". */
const LINK_LIKE = /:\/\/|www\.|[\p{L}\p{N}-]\.\p{L}{2,}/iu
/** Real job titles that look like domains: "Node.js Developer", "ASP.NET Engineer". */
const TECH_NAMES = /\b\w+\.js\b|\basp\.net\b/gi

function clean(value: string | undefined): string {
  return (value ?? '').replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').trim()
}

/** Returns undefined for anything that does not look like a person's name. */
export function safeName(value: string | undefined): string | undefined {
  const name = clean(value)
  if (!name || name.length > MAX_NAME || name.split(' ').length > 6) return undefined
  if (!/^[\p{L}\p{M} .,'’-]+$/u.test(name) || LINK_LIKE.test(name)) return undefined
  return name
}

/** Returns undefined for anything that does not look like a job title. */
export function safeRole(value: string | undefined): string | undefined {
  const role = clean(value)
  if (!role || role.length > MAX_ROLE || role.split(' ').length > 10) return undefined
  if (!/^[\p{L}\p{M}\p{N} .,'’&/+#()-]+$/u.test(role)) return undefined
  if (LINK_LIKE.test(role.replace(TECH_NAMES, ''))) return undefined
  return role
}

/**
 * Fixed wording on purpose. Names and roles come from the uploaded file, often typed by
 * the candidate, so they must never be able to influence the rest of the message.
 */
export function buildRejectionEmail(input: { name?: string, role?: string }) {
  const name = safeName(input.name)
  const role = safeRole(input.role)
  return {
    subject: 'Update on your application',
    text: [
      name ? `Hi ${name},` : 'Hi there,',
      '',
      `Thank you for your interest in ${role ? `the ${role} position` : 'joining our team'} and for the time you put into your application.`,
      '',
      'We have decided not to move forward with your application. We know this is disappointing news, and we appreciate the effort you made.',
      '',
      'We wish you all the best with your search.',
      '',
      'The Hiring Team',
    ].join('\n'),
  }
}
