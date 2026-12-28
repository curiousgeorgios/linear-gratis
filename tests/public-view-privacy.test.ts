import assert from 'node:assert/strict'
import { beforeEach, describe, test } from 'node:test'
import bcrypt from 'bcryptjs'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextRequest } from 'next/server'

const { mock } = require('bun:test') as { mock: { module: (path: string, factory: () => Record<string, unknown>) => void } }

const TEAM_ID = '22222222-2222-4222-8222-222222222222'
const PROJECT_ID = '33333333-3333-4333-8333-333333333333'
const baseView: Record<string, unknown> = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'demo',
  user_id: 'user-1',
  linear_connection_id: 'connection-1',
  team_id: TEAM_ID,
  is_active: true,
  expires_at: null,
  password_protected: false,
  allowed_statuses: [],
  show_comments: true,
  show_activity: true,
  hide_personal_details: true,
  hidden_names: ['Private Mention'],
}
let view: Record<string, unknown> | null = baseView
let token: string | null = 'test-token'
const row = {
  select: () => row,
  eq: () => row,
  is: () => row,
  update: () => row,
  single: async () => ({ data: view }),
}
mock.module('@/lib/supabase', () => ({ supabaseAdmin: { from: () => row } }))
mock.module('@/lib/linear-connection', () => ({ resolveLinearToken: async () => token }))

const list = await import('../src/app/api/public-view/[slug]/route')
const detail = await import('../src/app/api/public-view/[slug]/issue/[issueId]/route')
const file = await import('../src/app/api/public-view/[slug]/file/route')
const updates = await import('../src/app/api/public-view/[slug]/project-updates/route')
const { collectPersonalDetails, hidePersonalText } = await import('../src/lib/personal-details')
const { ViewPrivacyFields, viewPrivacyColumns, viewPrivacyFrom, DEFAULT_VIEW_PRIVACY } = await import('../src/components/view-privacy-fields')

const SECRET = /Quentin|Zelda|Ophelia|Private Mention|Barnaby|@example|0412|uploads\.linear|avatar\.example|linear\.app\/demo/i
const assignee = { id: 'user-2', name: 'Quentin Smythe', avatarUrl: 'https://avatar.example/q.png' }
const text = [
  'Submitted by: Zelda Marchetti (zelda@example.org)',
  'Private Mention rang 0412 345 678.',
  '![shot](https://uploads.linear.app/a/b) and Barnaby agreed.',
].join('\n')

function issue(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id, identifier: `DEMO-${id}`, title: `Fix for Quentin ${id}`, description: text, priority: 2, priorityLabel: 'High',
    url: `https://linear.app/demo/issue/DEMO-${id}/fix-for-quentin`, team: { id: TEAM_ID }, project: { id: PROJECT_ID },
    state: { id: 's', name: 'Todo', color: '#123456', type: 'unstarted' }, assignee,
    labels: { nodes: [] }, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    comments: { nodes: [{ id: 'c', body: 'Thanks Zelda, from Ophelia', createdAt: '2026-01-02T00:00:00Z', user: { id: 'user-3', name: 'Ophelia Grant' } }] },
    history: { nodes: [{ id: 'h', createdAt: '2026-01-02T00:00:00Z', actor: { name: 'Ophelia Grant', avatarUrl: 'https://avatar.example/o.png' }, fromAssignee: assignee, toAssignee: assignee }] },
    ...overrides,
  }
}

let issues: Array<Record<string, unknown>> = []
let membersFail = false
let updatesReply: (() => Response) | null = null
const people = { nodes: [{ name: 'Barnaby Okafor', displayName: 'barnaby', email: 'barnaby@example.org' }], pageInfo: { hasNextPage: false } }

async function withLinear(run: () => Promise<Response>): Promise<Response> {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { query } = JSON.parse(String(init?.body)) as { query: string }
    if (/\bmembers\b/.test(query)) {
      if (membersFail) return Response.json({ errors: [{ message: 'no' }] })
      return Response.json({ data: { team: { members: people }, project: { teams: { nodes: [{ members: people }] } } } })
    }
    if (query.includes('projectUpdates')) {
      if (updatesReply) return updatesReply()
      return Response.json({ data: { project: { id: PROJECT_ID, name: 'Demo', progress: 0.5, state: 'started', projectUpdates: { nodes: [{
        id: 'u', body: 'Barnaby and Ophelia shipped it', diffMarkdown: 'Zelda changed', isDiffHidden: false, health: 'onTrack',
        createdAt: '2026-01-01T00:00:00Z', user: { id: 'user-3', name: 'Ophelia Grant', displayName: 'ophelia', avatarUrl: 'https://avatar.example/o.png' },
      }] } } } })
    }
    if (/\bissue\(/.test(query)) return Response.json({ data: { issue: issues[0] } })
    return Response.json({ data: { issues: { nodes: issues, pageInfo: { hasNextPage: false, endCursor: null } } } })
  }) as typeof fetch
  try {
    return await run()
  } finally {
    globalThis.fetch = originalFetch
  }
}

const request = (path: string) => new NextRequest(`https://linear.gratis/api/public-view/demo${path}`)
const params = Promise.resolve({ slug: 'demo' })
const loadList = () => withLinear(() => list.GET(request(''), { params }))
const loadIssue = () => withLinear(() => detail.GET(request('/issue/1'), { params: Promise.resolve({ slug: 'demo', issueId: '1' }) }))
const loadUpdates = () => withLinear(() => updates.GET(request('/project-updates'), { params }))
const identifiers = async (response: Response) =>
  (await response.json() as { issues: Array<{ identifier: string }> }).issues.map((item) => item.identifier)

beforeEach(() => {
  view = baseView
  issues = [issue('1')]
  membersFail = false
  updatesReply = null
  token = 'test-token'
})

describe('hiding personal details', () => {
  test('leaves none anywhere in a list, an issue or a project update', async () => {
    for (const load of [loadList, loadIssue]) {
      const response = await load()
      assert.equal(response.status, 200)
      const body = await response.text()
      assert.doesNotMatch(body, SECRET)
      assert.match(body, /Fix for \[name hidden\]/)
    }

    view = { ...baseView, team_id: null, project_id: PROJECT_ID }
    const response = await loadUpdates()
    assert.equal(response.status, 200)
    const body = await response.text()
    assert.doesNotMatch(body, SECRET)
    assert.match(body, /shipped it/)
  })

  test('changes nothing when the option is off', async () => {
    view = { ...baseView, hide_personal_details: false }
    const body = await (await loadList()).text()
    assert.match(body, /Quentin Smythe/)
    assert.match(body, /zelda@example\.org/)
    assert.doesNotMatch(body, /hidden_names|Private Mention"/)
  })

  test('shows nothing if the list of names cannot be loaded', async () => {
    membersFail = true
    for (const load of [loadList, loadIssue]) {
      const response = await load()
      assert.equal(response.status, 500)
      assert.doesNotMatch(await response.text(), SECRET)
    }
  })

  test('refuses attachments', async () => {
    assert.equal((await withLinear(() => file.GET(request('/file?path=a/b'), { params }))).status, 404)
  })

  test('keeps ordinary words and links that share letters with a name', () => {
    const details = collectPersonalDetails(['Mark Bell', 'Sam O’Neil'], [])
    assert.equal(
      hidePersonalText('Mark it done, the same way as [docs](https://example.org/a). Ask Mark Bell or Sam.', details),
      'Mark it done, the same way as [docs](https://example.org/a). Ask [name hidden] or [name hidden].',
    )
    assert.equal(hidePersonalText('Version 1.0412.345 costs $0412', collectPersonalDetails([], [])), 'Version 1.0412.345 costs $0412')
  })
})

describe('reviewing new issues', () => {
  const rules = { review_issues_after: '2026-06-01T00:00:00Z', published_label_id: 'public' }

  test('holds new issues back until they carry the label', async () => {
    view = { ...baseView, ...rules }
    const later = { createdAt: '2026-06-02T00:00:00Z' }
    issues = [
      issue('1'),
      issue('2', later),
      issue('3', { ...later, labels: { nodes: [{ id: 'public', name: 'Public', color: '#000' }] } }),
      issue('4', { createdAt: null }),
    ]
    const response = await loadList()
    assert.match(await response.clone().text(), /"reviews_new_issues":true/)
    assert.deepEqual(await identifiers(response), ['DEMO-1', 'DEMO-3'])

    issues = [issue('2', later)]
    assert.equal((await loadIssue()).status, 404)

    view = { ...baseView, ...rules, published_label_id: null }
    issues = [issue('3', { ...later, labels: { nodes: [{ id: 'public', name: 'Public', color: '#000' }] } })]
    assert.deepEqual(await identifiers(await loadList()), [])
  })

  test('keeps the original date when the option is turned off and on again', () => {
    const saved = viewPrivacyFrom({ ...baseView, ...rules } as never)
    assert.deepEqual(viewPrivacyColumns({ ...saved, reviewNewIssues: false }), {
      hide_personal_details: true, hidden_names: ['Private Mention'], review_issues_after: null, published_label_id: null,
    })
    assert.equal(viewPrivacyColumns({ ...saved, reviewNewIssues: true }).review_issues_after, rules.review_issues_after)

    const fresh = viewPrivacyColumns({ ...DEFAULT_VIEW_PRIVACY, reviewNewIssues: true, hiddenNames: ' Ann \nBo, Ann\n' })
    assert.ok(Math.abs(Date.parse(fresh.review_issues_after!) - Date.now()) < 5000)
    assert.deepEqual(fresh.hidden_names, ['Ann', 'Bo'])
  })
})

describe('the privacy settings', () => {
  const render = (value: typeof DEFAULT_VIEW_PRIVACY) => renderToStaticMarkup(createElement(ViewPrivacyFields, {
    id: 'view', value, onChange: () => {}, labels: [{ id: 'public', name: 'Public' }],
  }))

  test('ask for names and a label only when they are needed', () => {
    const off = render(DEFAULT_VIEW_PRIVACY)
    assert.doesNotMatch(off, /Other names to hide|Label that publishes/)
    assert.match(off, /Existing issues stay visible/)

    const on = render({ ...DEFAULT_VIEW_PRIVACY, hidePersonalDetails: true, reviewNewIssues: true, hiddenNames: 'Ann' })
    assert.match(on, /<textarea[^>]*>Ann</)
    assert.match(on, /Without a label, new issues never appear/)

    const saved = render({ ...DEFAULT_VIEW_PRIVACY, reviewNewIssues: true, reviewIssuesAfter: '2026-06-01T00:00:00Z', publishedLabelId: 'public' })
    assert.match(saved, /Issues created after [^<]*2026/)
    assert.doesNotMatch(saved, /Without a label/)
  })
})

describe('opening a view', () => {
  const unlock = (body: unknown, slug = 'demo') => withLinear(() => list.POST(
    new NextRequest('https://linear.gratis/api/public-view/demo', { method: 'POST', body: JSON.stringify(body) }),
    { params: Promise.resolve({ slug }) },
  ))

  test('needs the password, then remembers it', async () => {
    process.env.ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64')
    view = { ...baseView, password_protected: true, password_hash: await bcrypt.hash('open sesame', 4) }

    assert.equal((await loadList()).status, 401)
    assert.equal((await unlock({})).status, 401)
    assert.equal((await unlock({ password: 'wrong' })).status, 401)

    const opened = await unlock({ password: 'open sesame' })
    assert.equal(opened.status, 200)
    assert.doesNotMatch(await opened.text(), SECRET)
    const cookie = opened.headers.get('set-cookie')!.split(';')[0]
    const again = await withLinear(() => list.GET(
      new NextRequest('https://linear.gratis/api/public-view/demo', { headers: { cookie } }), { params },
    ))
    assert.equal(again.status, 200)
  })

  test('refuses views that are missing, expired or not protected', async () => {
    assert.equal((await unlock({ password: 'x' }, '')).status, 400)
    assert.equal((await unlock({ password: 'x' })).status, 400)
    for (const [state, status] of [[null, 404], [{ ...baseView, expires_at: '2020-01-01T00:00:00Z' }, 410]] as const) {
      view = state
      assert.equal((await unlock({ password: 'x' })).status, status)
      assert.equal((await loadList()).status, status)
    }
  })

  test('reports a missing connection', async () => {
    token = null
    assert.equal((await loadList()).status, 500)
  })
})

describe('project updates', () => {
  test('are refused when turned off, or when the view has no project', async () => {
    assert.equal((await loadUpdates()).status, 400)
    view = { ...baseView, project_id: PROJECT_ID, show_project_updates: false }
    assert.equal((await loadUpdates()).status, 403)
    view = null
    assert.equal((await loadUpdates()).status, 404)
    view = { ...baseView, project_id: PROJECT_ID }
    token = null
    assert.equal((await loadUpdates()).status, 500)
  })

  test('report an upstream failure', async () => {
    view = { ...baseView, project_id: PROJECT_ID }
    for (const reply of [
      () => new Response('down', { status: 503 }),
      () => Response.json({ errors: [{ message: 'nope' }] }),
      () => Response.json({ data: { project: null } }),
    ]) {
      updatesReply = reply
      assert.equal((await loadUpdates()).status, 500)
    }
  })
})
