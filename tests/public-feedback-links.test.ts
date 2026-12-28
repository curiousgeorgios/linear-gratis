import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { NextRequest } from 'next/server'
import { appendAttachmentMarkdown } from '../src/lib/attachment-markdown'
import { createWebhookSignature } from '../src/lib/webhook-signature'

const { mock } = require('bun:test') as { mock: { module: (path: string, factory: () => Record<string, unknown>) => void } }

const created: string[] = []
const keys: Array<string | undefined> = []
const openView = { id: 'view-1', slug: 'demo', is_active: true, expires_at: null, allow_issue_creation: true }
let view: Record<string, unknown> | null = openView
let token: string | null = 'test-token'
let allowed = true
let failCreate = false
const query = {
  select: () => query,
  eq: () => query,
  single: async () => ({ data: view }),
}
mock.module('@/lib/supabase', () => ({
  supabaseAdmin: { from: () => query, rpc: async () => ({ data: { allowed }, error: null }) },
}))
mock.module('@/lib/public-view-issue-creation', () => ({
  appendAttachmentMarkdown,
  resolveLinearTokenForPublicView: async () => token,
  createIssueForPublicView: async (_token: string, _view: unknown, input: { description: string; idempotencyKey?: string }) => {
    keys.push(input.idempotencyKey)
    if (failCreate) return { ok: false, status: 502, error: 'Linear refused', details: 'nope' }
    created.push(input.description)
    return { ok: true, issue: { id: 'issue-1' } }
  },
}))

process.env.FEEDBACK_WEBHOOK_SECRET = 'test-feedback-secret'

const { POST } = await import('../src/app/api/public-view/[slug]/feedback/route')
const { collectPersonalDetails, hidePersonalText } = await import('../src/lib/personal-details')

const LINK = '![x](https://uploads.linear.app/aaaa/bbbb)'

async function send(payload: Record<string, unknown>, options: { sync?: boolean; signature?: string; raw?: string } = {}) {
  const body = options.raw ?? JSON.stringify({ source: { tool: 'test' }, summary: 'Feedback', ...payload })
  const url = `https://linear.gratis/api/public-view/demo/feedback${options.sync === false ? '' : '?sync=1'}`
  const signature = options.signature ?? createWebhookSignature(body, 'test-feedback-secret')
  return POST(
    new NextRequest(url, { method: 'POST', body, headers: { 'x-linear-gratis-signature': signature } }),
    { params: Promise.resolve({ slug: 'demo' }) },
  )
}

async function withLinearUploads<T>(run: () => Promise<T>, succeed = true): Promise<T> {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method !== 'POST') return new Response(null, { status: 200 })
    return Response.json({ data: { fileUpload: {
      success: succeed,
      uploadFile: { uploadUrl: 'https://storage.example.test/put', assetUrl: 'https://uploads.linear.app/own/file', headers: [] },
    } } })
  }) as typeof fetch
  try {
    return await run()
  } finally {
    globalThis.fetch = originalFetch
  }
}

const attachment = { fileName: 'shot.png', contentType: 'image/png', dataBase64: 'data:image/png;base64,aGVsbG8=' }

describe('feedback sent to Linear', () => {
  test('carries no upload link, wherever the payload hides it', async () => {
    for (const payload of [
      { context: { [LINK]: 'value in the key' } },
      { context: { dataBase64: LINK } },
      { items: [{ comment: 'hi', metadata: { [LINK]: 1 } }] },
      { items: [{ comment: LINK }] },
      { summary: LINK },
    ]) {
      created.length = 0
      const response = await send(payload)

      assert.equal(response.status, 200)
      assert.equal(created.length, 1)
      assert.match(created[0], /uploads\.linear\[\.\]app/)
      assert.doesNotMatch(created[0], /uploads\.linear\.app/)
    }
  })

  test('keeps the links of files it uploaded itself, whatever the caption says', async () => {
    created.length = 0
    await withLinearUploads(() => send({ attachments: [{ ...attachment, caption: LINK }] }))

    assert.match(created[0], /\]\(https:\/\/uploads\.linear\.app\/own\/file\)$/)
    assert.equal(created[0].match(/uploads\.linear\.app/g)?.length, 1)
  })

  test('creates one issue per annotation with its marker details', async () => {
    created.length = 0
    const response = await withLinearUploads(() => send({
      reporter: { name: 'Alex', email: 'alex@example.test', role: 'client' },
      context: { page: 'home' },
      output: 'structured',
      annotations: [
        { id: 'a1', comment: 'Fix spacing', x: 1.5, y: 2, boundingBox: { x: 1, y: 2, width: 3, height: 4 }, selectedText: 'one', nearbyText: 'two' },
        { id: 'a2', boundingBox: { unknown: true } },
      ],
      attachments: [{ ...attachment, annotationId: 'a1' }],
    }))

    assert.equal(response.status, 200)
    assert.equal(created.length, 2)
    assert.match(created[0], /x=1\.5, y=2/)
    assert.match(created[0], /shot\.png \(annotation a1/)
  })

  test('can be shown without its sender', async () => {
    for (const [name, mention] of [['Wilhelmina Frost', 'Wilhelmina'], ['Ana de Souza', 'Souza']]) {
      created.length = 0
      await withLinearUploads(() => send({
        reporter: { id: 'client-7', name, email: 'sender@example.test', role: 'principal' },
        items: [{ comment: 'The save button is broken' }],
        attachments: [attachment],
      }))
      assert.match(created[0], /client-7/)

      const details = collectPersonalDetails([], created)
      const shown = hidePersonalText(created[0], details)
      assert.match(shown, /save button is broken/)
      assert.doesNotMatch(shown, /Wilhelmina|Frost|Souza|client-7|principal|example\.test|Raw Payload|uploads\.linear/)
      assert.equal(hidePersonalText(`${mention} rang again`, details), '[name hidden] rang again')
    }
  })

  test('reports upload and issue creation failures', async () => {
    const upload = await withLinearUploads(() => send({ attachments: [attachment] }), false)
    assert.equal(upload.status, 502)
    const itemUpload = await withLinearUploads(() => send({ items: [{ attachments: [attachment] }] }), false)
    assert.equal(itemUpload.status, 502)
    const badBase64 = await send({ attachments: [{ ...attachment, dataBase64: '***' }] })
    assert.equal(badBase64.status, 400)

    failCreate = true
    assert.equal((await send({})).status, 502)
    assert.equal((await send({ items: [{ title: 'One' }] })).status, 502)
    failCreate = false
  })

  test('refuses requests it should not process', async () => {
    assert.equal((await send({}, { signature: 'sha256=wrong' })).status, 401)
    assert.equal((await send({}, { raw: '{' })).status, 400)
    assert.equal((await send({}, { raw: '{}' })).status, 400)

    allowed = false
    assert.equal((await send({})).status, 429)
    allowed = true

    for (const [state, status] of [
      [null, 404],
      [{ ...openView, expires_at: '2020-01-01T00:00:00Z' }, 410],
      [{ ...openView, allow_issue_creation: false }, 403],
    ] as const) {
      view = state
      assert.equal((await send({})).status, status)
    }
    view = openView

    token = null
    assert.equal((await send({})).status, 500)
    token = 'test-token'

    delete process.env.FEEDBACK_WEBHOOK_SECRET
    assert.equal((await send({})).status, 503)
    process.env.FEEDBACK_WEBHOOK_SECRET = 'test-feedback-secret'
  })

  test('saves before confirming where a repeated delivery is safe', async () => {
    process.env.LINEAR_API_ENDPOINTS = JSON.stringify([{ ids: ['view'], url: 'https://issues.example.org/graphql', token: 'custom-token' }])
    token = 'custom-token'
    try {
      const uploads: Array<string | null> = []
      const deliver = async (payload: Record<string, unknown>) => {
        keys.length = 0
        uploads.length = 0
        const originalFetch = globalThis.fetch
        globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
          if (init?.method !== 'POST') return new Response(null, { status: 200 })
          uploads.push(new Headers(init.headers).get('Idempotency-Key'))
          return Response.json({ data: { fileUpload: { success: true, uploadFile: {
            uploadUrl: 'https://issues.example.org/put', assetUrl: 'https://issues.example.org/files/1', headers: [],
          } } } })
        }) as typeof fetch
        try {
          const response = await send(payload, { sync: false })
          assert.equal(response.status, 200)
          assert.deepEqual((await response.json() as { issue: unknown }).issue, { id: 'issue-1' })
        } finally {
          globalThis.fetch = originalFetch
        }
        return [...uploads, ...keys]
      }
      const payload = { items: [{ comment: 'One', attachments: [attachment] }, { comment: 'Two' }], attachments: [attachment, attachment] }
      const first = await deliver(payload)

      assert.equal(new Set(first).size, 5)
      assert.ok(first.every((key) => /^[a-f0-9]{64}-[a-z0-9-]+$/.test(key ?? '')))
      assert.deepEqual(await deliver(payload), first)
      assert.notDeepEqual(await deliver({ ...payload, summary: 'Changed' }), first)
    } finally {
      token = 'test-token'
      delete process.env.LINEAR_API_ENDPOINTS
    }
  })

  test('still processes when background work is unavailable', async () => {
    created.length = 0
    const response = await send({}, { sync: false })

    assert.equal(response.status, 200)
    assert.equal(created.length, 1)
  })
})
