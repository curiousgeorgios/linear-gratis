import type { PublicView } from '@/lib/supabase'

type ViewRules = Pick<
  PublicView,
  | 'project_id'
  | 'team_id'
  | 'excluded_issue_ids'
  | 'allowed_statuses'
  | 'allowed_label_ids'
  | 'review_issues_after'
  | 'published_label_id'
>

type ViewIssue = {
  id: string
  identifier: string
  createdAt?: string | null
  state: { name: string }
  labels: Array<{ id: string }>
}

/** Whether a view may show an issue at all. Lists, details and references share this rule. */
export function isIssueVisible(view: ViewRules, issue: ViewIssue): boolean {
  const excluded = view.excluded_issue_ids ?? []
  if (excluded.includes(issue.id) || excluded.includes(issue.identifier)) return false

  if (view.allowed_statuses?.length && !view.allowed_statuses.includes(issue.state.name)) return false

  const labelIds = issue.labels.map((label) => label.id)
  if (view.allowed_label_ids?.length && !view.allowed_label_ids.some((id) => labelIds.includes(id))) return false

  if (view.review_issues_after) {
    const published = Boolean(view.published_label_id) && labelIds.includes(view.published_label_id!)
    // An issue with no readable date counts as new, so it stays hidden.
    const existing = Date.parse(issue.createdAt ?? '') <= Date.parse(view.review_issues_after)
    if (!published && !existing) return false
  }

  return true
}

export function issueBelongsToView(
  view: ViewRules,
  issue: { project?: { id: string } | null; team?: { id: string } | null },
): boolean {
  if (view.project_id) return issue.project?.id === view.project_id
  if (view.team_id) return issue.team?.id === view.team_id
  return false
}
