import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextRequest, NextResponse } from 'next/server'
import { issueCreationStubs } from './helpers/issue-creation-stubs'

const { mock } = require('bun:test') as { mock: { module: (path: string, factory: () => Record<string, unknown>) => void } }

const VIEW_ID = '11111111-1111-4111-8111-111111111111'
const TEAM_ID = '22222222-2222-4222-8222-222222222222'
const FILE_PATH = '6db02bb9-fba2-473b-8f9d-f38188e84813/d20adbea-186d-4643-ad07-004bda7d099d'
const FILE_URL = `https://uploads.linear.app/${FILE_PATH}`

const baseView: Record<string, unknown> = {
  id: VIEW_ID,
  slug: 'demo',
  team_id: TEAM_ID,
  user_id: 'user-1',
  linear_connection_id: 'connection-1',
  is_active: true,
  expires_at: null,
  password_protected: false,
  show_comments: true,
}
let view: Record<string, unknown> | null = baseView
const query = {
  select: () => query,
  eq: () => query,
  single: async () => ({ data: view }),
}
mock.module('@/lib/supabase', () => ({ supabaseAdmin: { from: () => query } }))
mock.module('@/lib/public-view-issue-creation', () => ({ ...issueCreationStubs, resolveLinearTokenForPublicView: async () => 'test-token' }))
mock.module('@/lib/linear-connection', () => ({
  resolveLinearToken: async () => 'test-token',
  getTokenForConnection: async () => 'test-token',
  getActiveConnectionIdForOrg: async () => 'connection-1',
}))

process.env.ACCESS_COOKIE_SECRET = process.env.ACCESS_COOKIE_SECRET || 'test-file-link-secret'

const { signPublicFileLinks, defuseUploadLinks } = await import('../src/lib/public-file-links')
const { GET } = await import('../src/app/api/public-view/[slug]/file/route')
const { GET: getIssue } = await import('../src/app/api/public-view/[slug]/issue/[issueId]/route')
const { LinearMarkdown } = await import('../src/components/issue-detail-shared')
const { setPublicViewAccessCookie } = await import('../src/lib/public-view-auth')

const demoView = { id: VIEW_ID, slug: 'demo' }

function signedLink(owner = demoView): string {
  const markdown = signPublicFileLinks(`![shot](${FILE_URL})`, owner)
  return markdown.slice(markdown.indexOf('(') + 1, -1)
}

type Upstream = { status?: number; headers?: Record<string, string>; body?: string }

async function requestFile(link: string, upstream: Upstream = {}, headers: Record<string, string> = {}) {
  const calls: Array<{ url: string; headers: Headers }> = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), headers: new Headers(init?.headers) })
    return new Response(upstream.body ?? 'file-bytes', {
      status: upstream.status ?? 200,
      headers: upstream.headers ?? { 'content-type': 'image/png' },
    })
  }) as typeof fetch
  try {
    const request = new NextRequest(new URL(link, 'https://linear.gratis'), { headers })
    const response = await GET(request, { params: Promise.resolve({ slug: 'demo' }) })
    return { response, calls }
  } finally {
    globalThis.fetch = originalFetch
  }
}

describe('permanent public file links', () => {
  test('rewrites image and file destinations to signed links on this app', () => {
    const result = signPublicFileLinks(`![shot](${FILE_URL})\n\n[spec.pdf](<${FILE_URL}>)`, demoView)

    assert.doesNotMatch(result, /uploads\.linear\.app/)
    assert.match(result, /^!\[shot\]\(\/api\/public-view\/demo\/file\?path=[^&)]+&sig=[0-9a-f]{64}\)/)
    assert.match(result, /\[spec\.pdf\]\(<\/api\/public-view\/demo\/file\?/)
  })

  test('is stable across requests, so copied links keep working', () => {
    assert.equal(signedLink(), signedLink())
  })

  test('drops an expiring signature already stored in the markdown', () => {
    const result = signPublicFileLinks(`![shot](${FILE_URL}?signature=abc.def-123)`, demoView)
    assert.equal(result, signPublicFileLinks(`![shot](${FILE_URL})`, demoView))
  })

  test('leaves other hosts and URLs outside link destinations alone', () => {
    const markdown = `![a](https://example.com/a.png) see ${FILE_URL} and https://uploads.linear.app.evil.test/x`
    assert.equal(signPublicFileLinks(markdown, demoView), markdown)
  })
})

describe('visitor text sent to Linear', () => {
  test('cannot smuggle in an upload link for the app to sign later', () => {
    for (const text of [
      `![x](${FILE_URL})`,
      `HTTPS://Uploads.Linear.App/${FILE_PATH}`,
      `![x](https://uploads&#46;linear&#x2e;app/${FILE_PATH})`,
      `![x](https://uploads\.linear&period;app/${FILE_PATH})`,
      `![x](https://uploads%2Elinear%2Eapp/${FILE_PATH})`,
      `![x](https://upl\u200boads\uff0elinear.app/${FILE_PATH})`,
    ]) {
      const defused = defuseUploadLinks(text)

      assert.match(defused, /uploads\.linear\[\.\]app/i, text)
      assert.doesNotMatch(signPublicFileLinks(defused, demoView), /\/api\/public-view/, text)
    }
  })

  test('leaves ordinary text exactly as written', () => {
    const text = 'See https://linear.app/x &amp; 50% of C:\\temp\\.env &#999999999; ![a](https://example.com/a.png)'
    assert.equal(defuseUploadLinks(text), text)
  })
})

describe('public file route', () => {
  test('serves an image using the view token', async () => {
    view = baseView
    const { response, calls } = await requestFile(signedLink())

    assert.equal(response.status, 200)
    assert.equal(await response.text(), 'file-bytes')
    assert.equal(calls[0].url, FILE_URL)
    assert.equal(calls[0].headers.get('authorization'), 'test-token')
    assert.equal(response.headers.get('content-type'), 'image/png')
    assert.equal(response.headers.get('content-disposition'), 'inline')
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    assert.match(response.headers.get('cache-control') ?? '', /private/)
  })

  test('refuses a path the app did not sign', async () => {
    view = baseView
    const { response, calls } = await requestFile(signedLink().replace('d20adbea', 'ffffffff'))

    assert.equal(response.status, 404)
    assert.equal(calls.length, 0)
  })

  test('refuses a signature issued for another view', async () => {
    view = baseView
    const { response, calls } = await requestFile(signedLink({ id: 'other-view', slug: 'demo' }))

    assert.equal(response.status, 404)
    assert.equal(calls.length, 0)
  })

  test('stops serving once the view is disabled, expired or locked', async () => {
    const link = signedLink()
    for (const [state, status] of [
      [null, 404],
      [{ ...baseView, expires_at: '2020-01-01T00:00:00Z' }, 410],
      [{ ...baseView, password_protected: true, password_hash: 'hash' }, 401],
    ] as const) {
      view = state
      const { response, calls } = await requestFile(link)
      assert.equal(response.status, status)
      assert.equal(calls.length, 0)
    }
    view = baseView
  })

  test('serves a locked view to a visitor holding its password cookie', async () => {
    view = { ...baseView, password_protected: true, password_hash: 'hash' }
    const unlocked = new NextResponse()
    setPublicViewAccessCookie(unlocked, { id: VIEW_ID, password_hash: 'hash' })
    const cookie = unlocked.cookies.getAll()[0]
    const { response } = await requestFile(signedLink(), {}, { cookie: `${cookie.name}=${cookie.value}` })

    assert.equal(response.status, 200)
    view = baseView
  })

  test('never renders scriptable files on this origin', async () => {
    view = baseView
    for (const type of ['text/html; charset=utf-8', 'image/svg+xml', 'application/xhtml+xml', 'text/xml']) {
      const { response } = await requestFile(signedLink(), {
        headers: { 'content-type': type, 'content-disposition': 'inline; filename="page.html"' },
      })
      assert.equal(response.headers.get('content-disposition'), 'attachment; filename="page.html"', type)
      assert.match(response.headers.get('content-security-policy') ?? '', /sandbox/)
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
    }
  })

  test('sends only the content type it checked when showing a file inline', async () => {
    view = baseView
    const { response } = await requestFile(signedLink(), { headers: { 'content-type': 'image/png;,text/html' } })

    assert.equal(response.headers.get('content-type'), 'image/png')
  })

  test('forwards range requests so video can seek', async () => {
    view = baseView
    const { response, calls } = await requestFile(
      signedLink(),
      { status: 206, headers: { 'content-type': 'video/mp4', 'content-range': 'bytes 0-3/10' } },
      { range: 'bytes=0-3' },
    )

    assert.equal(calls[0].headers.get('range'), 'bytes=0-3')
    assert.equal(response.status, 206)
    assert.equal(response.headers.get('content-range'), 'bytes 0-3/10')
  })

  test('reports upstream failures without leaking Linear responses', async () => {
    view = baseView
    for (const [upstreamStatus, status] of [[404, 404], [401, 502], [500, 502]]) {
      const { response } = await requestFile(signedLink(), { status: upstreamStatus, body: 'secret detail' })
      assert.equal(response.status, status)
      assert.doesNotMatch(await response.text(), /secret detail/)
    }
  })
})

describe('public issue detail files', () => {
  test('returns signed links for descriptions and comments', async () => {
    view = baseView
    const originalFetch = globalThis.fetch
    globalThis.fetch = (async () => Response.json({
      data: {
        issue: {
          id: 'issue-1',
          identifier: 'DEMO-1',
          title: 'Files',
          description: `![shot](${FILE_URL})`,
          priority: 0,
          priorityLabel: 'No priority',
          url: 'https://linear.app/demo/issue/DEMO-1',
          team: { id: TEAM_ID },
          state: { id: 'state-1', name: 'Todo', color: '#000000', type: 'unstarted' },
          labels: { nodes: [] },
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
          comments: { nodes: [{ id: 'c1', body: `[log.txt](${FILE_URL})`, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }] },
        },
      },
    })) as unknown as typeof fetch
    try {
      const response = await getIssue(
        new NextRequest('https://linear.gratis/api/public-view/demo/issue/issue-1'),
        { params: Promise.resolve({ slug: 'demo', issueId: 'issue-1' }) },
      )
      const { issue } = await response.json() as { issue: { description: string; comments: Array<{ body: string }> } }

      assert.equal(issue.description, signPublicFileLinks(`![shot](${FILE_URL})`, demoView))
      assert.equal(issue.comments[0].body, signPublicFileLinks(`[log.txt](${FILE_URL})`, demoView))
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('uploaded file links in markdown', () => {
  test('keep their filename instead of becoming an issue chip', () => {
    for (const href of [signedLink({ id: VIEW_ID, slug: 'team-2026' }), `${FILE_URL}/abc-123`]) {
      const markup = renderToStaticMarkup(
        createElement(LinearMarkdown, { references: {}, children: `[ABC-1 notes.pdf](${href})` }),
      )

      assert.match(markup, />ABC-1 notes\.pdf<\/a>/)
      assert.doesNotMatch(markup, /not-prose/)
    }
  })
})
