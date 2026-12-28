import { hidePerson, hidePersonalText, type PersonalDetails } from '@/lib/personal-details'
import type { LinearIssue, RoadmapIssue } from '@/lib/linear'
import type { PublicView, Roadmap } from '@/lib/supabase'

export function redactPublicViewIssue(
  source: LinearIssue,
  view: PublicView,
  details: PersonalDetails | null = null,
): LinearIssue {
  const showPriorities = view.show_priorities !== false
  const issue = details
    ? {
        ...source,
        title: hidePersonalText(source.title, details),
        description: source.description && hidePersonalText(source.description, details),
        assignee: hidePerson(source.assignee),
        labels: source.labels.map((label) => ({ ...label, name: hidePersonalText(label.name, details) })),
        // Linear puts the title in the address.
        url: '',
      }
    : source

  return {
    ...issue,
    description: view.show_descriptions !== false ? issue.description : undefined,
    assignee: view.show_assignees !== false ? issue.assignee : undefined,
    labels: view.show_labels !== false ? issue.labels : [],
    priority: showPriorities ? issue.priority : 0,
    priorityLabel: showPriorities ? issue.priorityLabel : 'No priority',
    estimate: showPriorities ? issue.estimate : undefined,
  }
}

export function redactRoadmapIssue(issue: RoadmapIssue, roadmap: Roadmap): RoadmapIssue {
  return {
    ...issue,
    description: roadmap.show_item_descriptions !== false ? issue.description : undefined,
    dueDate: roadmap.show_item_dates !== false ? issue.dueDate : undefined,
  }
}
