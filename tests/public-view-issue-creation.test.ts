import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import type * as IssueCreation from '../src/lib/public-view-issue-creation'

const { mock } = require('bun:test') as { mock: { module: (path: string, factory: () => Record<string, unknown>) => void } }
mock.module('@/lib/linear-connection', () => ({ resolveLinearToken: async () => 'token' }))
// Other test files replace this module for the whole run. The suffix loads the real one.
const realModule = '../src/lib/public-view-issue-creation?real'
const { createIssueForLinearSource, createIssueForPublicView, resolveLinearTokenForPublicView } =
  (await import(realModule)) as typeof IssueCreation

const originalFetch = globalThis.fetch
const originalError = console.error

type Call = { operation: string; variables: Record<string, unknown>; authorization: string | null }

const label = (id: string) => ({ id, name: id, color: '#000000' })
const state = (id: string, type: string) => ({ id, name: id, type, color: '#000000' })
const created = { id: 'issue-1', identifier: 'ABC-1', title: 'Created' }

let calls: Call[]
let teams: Record<string, unknown>
let projectTeams: Array<{ id: string; name: string }>
let failing: Record<string, unknown>

function answer(operation: string, variables: Record<string, unknown>) {
  if (operation in failing) return failing[operation]
  if (operation === 'TeamMetadata') return { data: { team: teams[variables.teamId as string] ?? null } }
  if (operation === 'ProjectTeams') return { data: { project: { teams: { nodes: projectTeams } } } }
  return { data: { issueCreate: { success: true, issue: created } } }
}

const createdInput = () =>
  calls.find((call) => call.operation === 'IssueCreate')?.variables.input as Record<string, unknown> | undefined

function assertCreated(expected: Record<string, unknown>) {
  const input = createdInput()
  for (const [name, value] of Object.entries(expected)) assert.deepEqual(input?.[name], value, name)
}

beforeEach(() => {
  calls = []
  failing = {}
  projectTeams = [{ id: 'team-a', name: 'A' }, { id: 'team-b', name: 'B' }]
  teams = {
    'team-a': {
      id: 'team-a', name: 'A', triageEnabled: false, triageIssueState: null,
      states: { nodes: [state('backlog', 'backlog'), state('todo', 'unstarted')] },
      labels: { nodes: [label('bug'), label('public')] },
    },
    'team-b': {
      id: 'team-b', name: 'B', triageEnabled: true, triageIssueState: state('triage', 'triage'),
      states: { nodes: [state('todo-b', 'unstarted')] },
      labels: { nodes: [label('design')] },
    },
  }
  console.error = () => {}
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const { query, variables } = JSON.parse(String(init?.body)) as { query: string; variables: Record<string, unknown> }
    const operation = /(?:query|mutation)\s+(\w+)/.exec(query)?.[1] ?? ''
    calls.push({ operation, variables, authorization: new Headers(init?.headers).get('authorization') })
    return Response.json(answer(operation, variables))
  }) as typeof fetch
})

afterEach(() => {
  globalThis.fetch = originalFetch
  console.error = originalError
})

describe('creating an issue for a team', () => {
  test('starts in the first unstarted state and trims the title', async () => {
    const result = await createIssueForLinearSource('token', { teamId: 'team-a' }, { title: '  Broken  ', description: 'Details' })

    assert.deepEqual(result, { ok: true, issue: created })
    assert.deepEqual(createdInput(), { title: 'Broken', description: 'Details', stateId: 'todo', priority: 0, teamId: 'team-a' })
    assert.ok(calls.every((call) => call.authorization?.includes('token')))
  })

  test('uses triage when the team has it', async () => {
    await createIssueForLinearSource('token', { teamId: 'team-b' }, { title: 'New', templateId: 'template-1' })
    assert.deepEqual(createdInput(), { title: 'New', stateId: 'triage', priority: 0, teamId: 'team-b', templateId: 'template-1' })
  })

  test('falls back to the first state when none is unstarted', async () => {
    teams['team-a'] = { id: 'team-a', name: 'A', states: { nodes: [state('doing', 'started')] } }
    await createIssueForLinearSource('token', { teamId: 'team-a' }, { title: 'New' })
    assertCreated({ stateId: 'doing' })
  })

  test('adds the view labels and the requested labels once each', async () => {
    await createIssueForLinearSource('token', { teamId: 'team-a', allowedLabelIds: ['bug'] }, { title: 'New', labelIds: ['bug', 'public'] })
    assertCreated({ labelIds: ['bug', 'public'] })
  })

  test("refuses another team's label without creating anything", async () => {
    const result = await createIssueForLinearSource('token', { teamId: 'team-a' }, { title: 'New', labelIds: ['design'] })
    assert.deepEqual(result, { ok: false, status: 400, error: 'One or more labels are not available for this source' })
    assert.equal(createdInput(), undefined)
  })
})

describe('creating an issue for a project', () => {
  test("uses the project's first team when no label is needed", async () => {
    await createIssueForLinearSource('token', { projectId: 'project-1' }, { title: 'New' })
    assertCreated({ teamId: 'team-a', projectId: 'project-1' })
  })

  test('picks the team that has the label', async () => {
    await createIssueForLinearSource('token', { projectId: 'project-1' }, { title: 'New', labelIds: ['design'] })
    assertCreated({ teamId: 'team-b', stateId: 'triage', labelIds: ['design'] })
  })

  test('refuses labels that no single team has', async () => {
    const result = await createIssueForLinearSource('token', { projectId: 'project-1' }, { title: 'New', labelIds: ['bug', 'design'] })
    assert.deepEqual(result, { ok: false, status: 400, error: 'One or more labels are not available for this source' })
    assert.equal(createdInput(), undefined)
  })

  test('refuses a project without a team', async () => {
    projectTeams = []
    const result = await createIssueForLinearSource('token', { projectId: 'project-1' }, { title: 'New' })
    assert.deepEqual(result, { ok: false, status: 400, error: 'No Linear team is available for this view source' })
  })
})

describe('when something is wrong', () => {
  test('needs a team or a project', async () => {
    const result = await createIssueForLinearSource('token', {}, { title: 'New' })
    assert.deepEqual(result, { ok: false, status: 400, error: 'No Linear project or team is configured' })
    assert.deepEqual(calls, [])
  })

  for (const [operation, source, error] of [
    ['TeamMetadata', { teamId: 'team-a' }, 'Failed to fetch view metadata'],
    ['ProjectTeams', { projectId: 'project-1' }, 'Failed to fetch view metadata'],
    ['TeamMetadata', { projectId: 'project-1' }, 'Failed to fetch view metadata'],
    ['IssueCreate', { teamId: 'team-a' }, 'Failed to create issue'],
  ] as const) {
    test(`reports a ${operation} error for a ${'teamId' in source ? 'team' : 'project'}`, async () => {
      const errors = [{ message: 'Upstream detail' }]
      failing = { [operation]: { errors } }
      assert.deepEqual(await createIssueForLinearSource('token', source, { title: 'New' }), { ok: false, status: 400, error, details: errors })
    })
  }

  test('reports a refusal that carries no error', async () => {
    failing = { IssueCreate: { data: { issueCreate: { success: false } } } }
    const result = await createIssueForLinearSource('token', { teamId: 'team-a' }, { title: 'New' })
    assert.deepEqual(result, { ok: false, status: 400, error: 'Failed to create issue' })
  })
})

describe('creating an issue from a public view', () => {
  const view = {
    id: 'view-1', user_id: 'user-1', team_id: 'team-a', linear_team_id: null, project_id: null, linear_project_id: null,
    allowed_label_ids: ['bug', 'public'], review_issues_after: null, published_label_id: 'public',
  } as unknown as Parameters<typeof createIssueForPublicView>[1]

  test("uses the view's own connection", async () => {
    assert.equal(await resolveLinearTokenForPublicView(view), 'token')
  })

  test('keeps every label when issues are not reviewed', async () => {
    await createIssueForPublicView('token', view, { title: 'New' })
    assertCreated({ labelIds: ['bug', 'public'] })
  })

  test('never publishes an issue that should be reviewed first', async () => {
    await createIssueForPublicView('token', { ...view, review_issues_after: '2026-01-01T00:00:00Z' }, { title: 'New', labelIds: ['public'] })
    assertCreated({ labelIds: ['bug'] })
  })
})
