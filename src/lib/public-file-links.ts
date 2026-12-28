// Server only. Files on uploads.linear.app (or a configured equivalent) need a token, so public
// views link to /api/public-view/[slug]/file instead. Each link carries an
// HMAC over (view, path): it never expires, and visitors cannot use the route
// to fetch a file the view never showed them.

import { createHmac, timingSafeEqual } from 'node:crypto'
import { configuredUploadUrls, LINEAR_UPLOADS_URL } from '@/lib/linear-endpoint'

// Markdown link and image destinations only: `](url` or `](<url`. A bare URL in
// prose is left alone, as is any signature Linear itself already appended.
const SEGMENT = String.raw`(?:[\w~-]|%[0-9A-Fa-f]{2})+(?:\.(?:[\w~-]|%[0-9A-Fa-f]{2})+)*`

const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function uploadDestinations(uploads: string): RegExp {
  return new RegExp(
    String.raw`(\]\(\s*<?)${escapePattern(uploads)}/(${SEGMENT}(?:/${SEGMENT})*)(?:\?signature=[\w.~%+-]*[\w-])?`,
    'g',
  )
}

function getSecret(): string {
  const secret = process.env.ACCESS_COOKIE_SECRET || process.env.ENCRYPTION_KEY
  if (!secret) {
    throw new Error('ACCESS_COOKIE_SECRET or ENCRYPTION_KEY is required for public file links')
  }
  return secret
}

function signPath(viewId: string, path: string): string {
  // The prefix keeps these signatures distinct from access cookie signatures.
  return createHmac('sha256', getSecret()).update(`public-file:v1\n${viewId}\n${path}`).digest('hex')
}

export function verifyPublicFileLink(viewId: string, path: string, signature: string): boolean {
  const expected = Buffer.from(signPath(viewId, path), 'utf8')
  const actual = Buffer.from(signature, 'utf8')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

// Visitors can submit text that the app later shows, and would then sign any
// upload URL in it, including one for a file they should not reach. Break such
// URLs before the text is sent to Linear. The checks decode the ways markdown
// and URLs can disguise a hostname.
function decodeDisguises(text: string): string {
  const fromCode = (match: string, code: number) =>
    code <= 0x10ffff ? String.fromCodePoint(code) : match
  return text
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => fromCode(match, parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (match, digits: string) => fromCode(match, Number(digits)))
    .replace(/&period;/g, '.')
    .replace(/\\(?=[!-/:-@[-`{-~])/g, '')
    .replace(/%([0-7][0-9a-f])/gi, (_match, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .normalize('NFKC')
    .replace(/\u3002/g, '.')
}

export function defuseUploadLinks(text: string): string {
  const hosts = configuredUploadUrls().map((url) => new URL(url).host)
  const pattern = new RegExp(hosts.map(escapePattern).join('|'), 'gi')
  const decoded = decodeDisguises(text)
  if (!pattern.test(decoded)) return text
  return decoded.replace(pattern, (host) => host.replace(/\.(?=[^.]*$)/, '[.]'))
}

export function signPublicFileLinks(
  markdown: string,
  view: { id: string; slug: string },
  uploads = LINEAR_UPLOADS_URL,
): string {
  return markdown.replace(uploadDestinations(uploads), (_match, opening: string, path: string) => {
    const query = `path=${encodeURIComponent(path)}&sig=${signPath(view.id, path)}`
    return `${opening}/api/public-view/${encodeURIComponent(view.slug)}/file?${query}`
  })
}
