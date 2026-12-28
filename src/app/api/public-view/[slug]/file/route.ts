import { NextRequest, NextResponse } from 'next/server'
import { linearEndpoint } from '@/lib/linear-endpoint'
import { verifyPublicFileLink } from '@/lib/public-file-links'
import { authorisePublicView } from '@/lib/public-view-auth'
import { resolveLinearTokenForPublicView } from '@/lib/public-view-issue-creation'

// Uploads are untrusted and served from our own origin, so only types that
// cannot run script are shown in the browser. Everything else downloads.
// SVG is deliberately absent; it still displays inside <img>.
const INLINE_TYPES = new Set([
  'image/avif',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
  'audio/mp4',
  'audio/mpeg',
  'audio/ogg',
  'audio/wav',
  'video/mp4',
  'video/quicktime',
  'video/webm',
])

const FORWARDED_HEADERS = ['content-type', 'content-range', 'accept-ranges', 'etag']

function notFound() {
  return NextResponse.json({ error: 'File not found' }, { status: 404 })
}

function fileHeaders(upstream: Response): Headers {
  const headers = new Headers()
  for (const name of FORWARDED_HEADERS) {
    const value = upstream.headers.get(name)
    if (value) headers.set(name, value)
  }
  // fetch() decompresses, so an encoded upstream length would be wrong.
  const length = upstream.headers.get('content-length')
  if (length && !upstream.headers.get('content-encoding')) headers.set('content-length', length)

  const type = (headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
  if (INLINE_TYPES.has(type)) {
    // Send only what was checked: browsers also split this header on commas.
    headers.set('content-type', type)
    headers.set('content-disposition', 'inline')
  } else {
    const disposition = upstream.headers.get('content-disposition') ?? ''
    const parameters = disposition.includes(';') ? disposition.slice(disposition.indexOf(';')) : ''
    headers.set('content-disposition', `attachment${parameters}`)
    headers.set('content-security-policy', "default-src 'none'; sandbox")
  }

  headers.set('x-content-type-options', 'nosniff')
  // Private: access depends on the view's password cookie and active state.
  headers.set('cache-control', 'private, max-age=3600')
  return headers
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string }> },
) {
  try {
    const { slug } = await params

    const auth = await authorisePublicView(slug, request)
    if (!auth.ok) return auth.response
    if (auth.view.hide_personal_details) return notFound()

    const path = request.nextUrl.searchParams.get('path') ?? ''
    const signature = request.nextUrl.searchParams.get('sig') ?? ''
    if (!path || !verifyPublicFileLink(auth.view.id, path, signature)) return notFound()

    const token = await resolveLinearTokenForPublicView(auth.view)
    if (!token) {
      return NextResponse.json({ error: 'Unable to load file' }, { status: 500 })
    }

    const requestHeaders = new Headers({ Authorization: token.trim() })
    const range = request.headers.get('range')
    if (range) requestHeaders.set('Range', range)

    const upstream = await fetch(`${linearEndpoint(token).uploads}/${path}`, { headers: requestHeaders })
    if (upstream.status === 404) return notFound()
    if (!upstream.ok) {
      console.error('Public file upstream error:', upstream.status)
      return NextResponse.json({ error: 'Unable to load file' }, { status: 502 })
    }

    return new NextResponse(upstream.body, { status: upstream.status, headers: fileHeaders(upstream) })
  } catch (error) {
    console.error('Public file API error:', error)
    return NextResponse.json({ error: 'Unable to load file' }, { status: 500 })
  }
}
