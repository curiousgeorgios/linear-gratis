import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextRequest } from 'next/server'

const { mock } = require('bun:test') as { mock: { module: (path: string, factory: () => Record<string, unknown>) => void } }

const VIEW_ID = '11111111-1111-4111-8111-111111111111'
const TEAM_ID = '22222222-2222-4222-8222-222222222222'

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
  show_activity: true,
}
let view: Record<string, unknown> = baseView
const query = {
  select: () => query,
  eq: () => query,
  is: () => query,
  update: () => query,
  single: async () => ({ data: view }),
}
mock.module('@/lib/supabase', () => ({ supabaseAdmin: { from: () => query } }))
mock.module('@/lib/linear-connection', () => ({
  resolveLinearToken: async () => 'test-token',
  getTokenForConnection: async () => 'test-token',
  getActiveConnectionIdForOrg: async () => 'connection-1',
}))

const { GET } = await import('../src/app/api/public-view/[slug]/issue/[issueId]/route')
const { LinearMarkdown, formatDate, formatRelativeDate, formatAbsoluteDate } = await import('../src/components/issue-detail-shared')

const state = { id: 'state-1', name: 'Todo', color: '#123456', type: 'unstarted' }
const person = { id: 'user-2', name: 'Alex' }

function issue(overrides: Record<string, unknown> = {}) {
  return {
    id: 'issue-1',
    identifier: 'DEMO-1',
    title: 'Visibility',
    description: 'Depends on DEMO-2, DEMO-3, DEMO-4 and DEMO-5',
    priority: 2,
    priorityLabel: 'High',
    estimate: 3,
    url: 'https://linear.app/demo/issue/DEMO-1',
    team: { id: TEAM_ID },
    state,
    assignee: person,
    labels: { nodes: [{ id: 'public', name: 'Public', color: '#000000' }] },
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    comments: { nodes: [] },
    history: { nodes: [
      { id: 'h1', createdAt: '2026-01-01T00:00:00Z', fromAssignee: person, toAssignee: person, fromPriority: 1, toPriority: 2, actor: person },
      { id: 'h2', createdAt: '2026-01-01T00:00:00Z', actor: null },
    ] },
    ...overrides,
  }
}

function reference(number: number, overrides: Record<string, unknown> = {}) {
  return {
    id: `issue-${number}`,
    identifier: `DEMO-${number}`,
    title: `Reference ${number}`,
    estimate: 1,
    url: `https://linear.app/demo/issue/DEMO-${number}`,
    team: { id: TEAM_ID },
    state,
    labels: { nodes: [{ id: 'public' }] },
    ...overrides,
  }
}

async function loadIssue(node: unknown, references: unknown[] = [], errors?: Array<{ message: string }>) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { query: string }
    if (body.query.includes('query ReferencedIssues')) return Response.json({ data: { issues: { nodes: references } } })
    return Response.json({ data: { issue: node }, errors })
  }) as typeof fetch
  try {
    return await GET(
      new NextRequest('https://linear.gratis/api/public-view/demo/issue/issue-1'),
      { params: Promise.resolve({ slug: 'demo', issueId: 'issue-1' }) },
    )
  } finally {
    globalThis.fetch = originalFetch
  }
}

describe('public issue detail visibility rules', () => {
  test('hides issues outside the view', async () => {
    for (const [rules, node] of [
      [{ excluded_issue_ids: ['issue-1'] }, issue()],
      [{}, issue({ team: { id: 'other-team' } })],
      [{ allowed_statuses: ['Done'] }, issue()],
      [{ allowed_label_ids: ['other-label'] }, issue()],
      [{}, null],
    ] as const) {
      view = { ...baseView, ...rules }
      assert.equal((await loadIssue(node)).status, 404)
    }
    view = baseView
  })

  test('only describes referenced issues the view also shows', async () => {
    view = { ...baseView, excluded_issue_ids: ['DEMO-3'], allowed_statuses: ['Todo'], allowed_label_ids: ['public'] }
    const response = await loadIssue(issue(), [
      reference(2),
      reference(3),
      reference(4, { state: { ...state, name: 'Done' } }),
      reference(5, { labels: { nodes: [] } }),
      reference(6, { team: { id: 'other-team' } }),
    ])
    const result = await response.json() as { issue: { referencedIssues: Record<string, unknown> } }

    assert.deepEqual(Object.keys(result.issue.referencedIssues), ['DEMO-2'])
    view = baseView
  })

  test('removes fields the view turns off', async () => {
    view = { ...baseView, show_descriptions: false, show_priorities: false, show_assignees: false, show_labels: false }
    const response = await loadIssue(issue())
    const result = await response.json() as { issue: Record<string, unknown> & { history: Array<Record<string, unknown>> } }

    assert.equal(result.issue.description, undefined)
    assert.equal(result.issue.priorityLabel, 'No priority')
    assert.equal(result.issue.assignee, undefined)
    assert.deepEqual(result.issue.labels, [])
    assert.equal(result.issue.history[0].fromAssignee, undefined)
    assert.equal(result.issue.history[0].toPriority, undefined)
    view = baseView
  })

  test('reports Linear errors as a failure', async () => {
    const response = await loadIssue(issue(), [], [{ message: 'nope' }])
    assert.equal(response.status, 500)
  })
})

describe('public markdown rendering', () => {
  test('renders every block type and issue reference', () => {
    const markdown = [
      '# One', '## Two', '### Three', 'Text with `code` and DEMO-2 plus DEMO-9.',
      '```ts\nconst a = 1\n```', '- [x] done', '1. first', '> quote', '---',
      '| a |\n| - |\n| b |', '![img](https://example.com/a.png)',
      '[site](https://example.com)', '[DEMO-2](https://linear.app/demo/issue/DEMO-2)',
    ].join('\n\n')
    const markup = renderToStaticMarkup(createElement(LinearMarkdown, {
      references: { 'DEMO-2': reference(2, { estimate: 2 }) },
      children: markdown,
    }))

    for (const tag of ['<h1', '<h2', '<h3', '<pre', '<input', '<ol', '<blockquote', '<hr', '<table', '<img']) {
      assert.ok(markup.includes(tag), tag)
    }
    assert.match(markup, /Reference 2/)
    assert.match(markup, /Estimate: 2 points/)
    assert.match(markup, />DEMO-9</)
    assert.match(markup, /href="https:\/\/example\.com"/)
  })

  test('formats relative and absolute dates', () => {
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()
    const day = 24 * 60

    assert.deepEqual(
      [0, 5, 120, 2 * day].map((minutes) => formatDate(ago(minutes))),
      ['just now', '5m ago', '2h ago', '2d ago'],
    )
    assert.deepEqual(
      [0, 5, 120, 2 * day, 14 * day, 90 * day, 800 * day].map((minutes) => formatRelativeDate(ago(minutes))),
      ['just now', '5m ago', '2h ago', '2d ago', '2w ago', '3mo ago', '2y ago'],
    )
    assert.match(formatDate(ago(30 * day)), /\d{4}$/)
    assert.match(formatAbsoluteDate('2026-02-19T12:00:00Z'), /2026/)
  })
})
