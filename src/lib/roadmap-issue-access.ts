import { NextResponse } from 'next/server'
import type { Roadmap } from '@/lib/supabase'
import { resolveLinearToken } from '@/lib/linear-connection'
import { linearFetch } from '@/lib/linear-endpoint'

type ResolveRoadmapIssueResult =
  | { ok: true; issueId: string; stateType: string }
  | { ok: false; response: NextResponse }

/**
 * Verify the requested Linear issue belongs to one of the roadmap's configured
 * projects. Token resolution goes through the roadmap's linear_connection_id
 * post-Fix-E; falls back to the legacy profile token while the migrate window
 * is open and a roadmap's linear_connection_id is null.
 */
export async function resolveRoadmapIssue(
  roadmap: Pick<Roadmap, 'user_id' | 'linear_connection_id' | 'linear_project_ids' | 'project_ids'>,
  requestedIssueId: string,
): Promise<ResolveRoadmapIssueResult> {
  const projectIds = roadmap.linear_project_ids?.length
    ? roadmap.linear_project_ids
    : (roadmap.project_ids ?? [])
  if (projectIds.length === 0) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Roadmap has no projects configured' }, { status: 400 }),
    }
  }

  const linearToken = await resolveLinearToken(roadmap)
  if (!linearToken) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Unable to validate roadmap item' }, { status: 500 }),
    }
  }

  const query = `
    query RoadmapIssueAccess($issueId: String!) {
      issue(id: $issueId) {
        id
        state {
          type
        }
        project {
          id
        }
      }
    }
  `

  const response = await linearFetch(linearToken, { query, variables: { issueId: requestedIssueId } })

  if (!response.ok) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Unable to validate roadmap item' }, { status: 502 }),
    }
  }

  const result = (await response.json()) as {
    data?: {
      issue?: {
        id: string
        state?: { type: string } | null
        project?: { id: string } | null
      } | null
    }
    errors?: Array<{ message: string }>
  }

  const issue = result.data?.issue
  if (
    result.errors
    || !issue?.state?.type
    || !issue.project?.id
    || !projectIds.includes(issue.project.id)
  ) {
    return {
      ok: false,
      response: NextResponse.json({ error: 'Roadmap item not found' }, { status: 404 }),
    }
  }

  return { ok: true, issueId: issue.id, stateType: issue.state.type }
}
