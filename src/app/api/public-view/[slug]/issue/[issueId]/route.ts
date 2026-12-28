import { NextRequest, NextResponse } from 'next/server';
import { signPublicFileLinks } from '@/lib/public-file-links';
import { authorisePublicView } from '@/lib/public-view-auth';
import { resolveLinearToken } from '@/lib/linear-connection';
import { hidePerson, hidePersonalText, loadPersonalDetails, type PersonalDetails } from '@/lib/personal-details';
import { isIssueVisible, issueBelongsToView } from '@/lib/public-view-visibility';
import type { PublicView } from '@/lib/supabase';
import { linearEndpoint, linearFetch } from '@/lib/linear-endpoint';

const ISSUE_IDENTIFIER_PATTERN = /\b[A-Z][A-Z0-9]*-\d+\b/g;
const MAX_REFERENCED_ISSUES = 100;

export type IssueComment = {
  id: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  user: {
    id: string;
    name: string;
    avatarUrl?: string;
  };
};

export type IssueHistory = {
  id: string;
  createdAt: string;
  fromState?: {
    name: string;
    color: string;
  };
  toState?: {
    name: string;
    color: string;
  };
  fromAssignee?: {
    name: string;
  };
  toAssignee?: {
    name: string;
  };
  fromPriority?: number;
  toPriority?: number;
  user?: {
    name: string;
    avatarUrl?: string;
  };
};

export type IssueDetail = {
  id: string;
  identifier: string;
  title: string;
  description?: string;
  priority: number;
  priorityLabel: string;
  estimate?: number;
  url: string;
  state: {
    id: string;
    name: string;
    color: string;
    type: string;
  };
  assignee?: {
    id: string;
    name: string;
    avatarUrl?: string;
  };
  labels: Array<{
    id: string;
    name: string;
    color: string;
  }>;
  createdAt: string;
  updatedAt: string;
  comments: IssueComment[];
  history: IssueHistory[];
  referencedIssues: Record<string, ReferencedIssue>;
};

export type ReferencedIssue = {
  id: string;
  identifier: string;
  title: string;
  estimate?: number;
  url: string;
  state: {
    id: string;
    name: string;
    color: string;
    type: string;
  };
};

function extractReferencedIssueIdentifiers(
  markdown: string | undefined,
  currentIdentifier: string,
): string[] {
  if (!markdown) return [];

  const identifiers = new Set<string>();
  for (const match of markdown.matchAll(ISSUE_IDENTIFIER_PATTERN)) {
    const identifier = match[0].toUpperCase();
    if (identifier === currentIdentifier.toUpperCase()) continue;
    identifiers.add(identifier);
    if (identifiers.size >= MAX_REFERENCED_ISSUES) break;
  }

  return Array.from(identifiers);
}

async function fetchReferencedIssues(
  apiToken: string,
  identifiers: string[],
  view: PublicView,
  details: PersonalDetails | null,
): Promise<Record<string, ReferencedIssue>> {
  if (identifiers.length === 0) return {};

  const query = `
    query ReferencedIssues($issueIds: [ID!], $first: Int!) {
      issues(first: $first, filter: { id: { in: $issueIds } }) {
        nodes {
          id
          identifier
          title
          estimate
          url
          createdAt
          team {
            id
          }
          project {
            id
          }
          state {
            id
            name
            color
            type
          }
          labels {
            nodes {
              id
            }
          }
        }
      }
    }
  `;

  const response = await linearFetch(apiToken, {
      query,
      variables: {
        issueIds: identifiers,
        first: identifiers.length,
      },
    });

  if (!response.ok) return {};

  const result = (await response.json()) as {
    data?: {
      issues?: {
        nodes: Array<{
          id: string;
          identifier: string;
          title: string;
          estimate?: number;
          url: string;
          createdAt: string;
          team?: { id: string } | null;
          project?: { id: string } | null;
          state: {
            id: string;
            name: string;
            color: string;
            type: string;
          };
          labels: {
            nodes: Array<{ id: string }>;
          };
        }>;
      };
    };
    errors?: Array<{ message: string }>;
  };

  if (result.errors || !result.data?.issues?.nodes) return {};

  const references: Record<string, ReferencedIssue> = {};
  for (const referencedIssue of result.data.issues.nodes) {
    if (!issueBelongsToView(view, referencedIssue)) continue;
    if (!isIssueVisible(view, { ...referencedIssue, labels: referencedIssue.labels.nodes })) continue;

    references[referencedIssue.identifier.toUpperCase()] = {
      id: referencedIssue.id,
      identifier: referencedIssue.identifier,
      title: details ? hidePersonalText(referencedIssue.title, details) : referencedIssue.title,
      estimate: view.show_priorities !== false ? referencedIssue.estimate : undefined,
      url: details ? '' : referencedIssue.url,
      state: referencedIssue.state,
    };
  }

  return references;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ slug: string; issueId: string }> }
) {
  try {
    const { slug, issueId } = await params;

    if (!issueId) {
      return NextResponse.json(
        { error: 'issueId parameter is required' },
        { status: 400 }
      );
    }

    // Auth first: is_active + expiry + password cookie.
    const auth = await authorisePublicView(slug, request);
    if (!auth.ok) return auth.response;
    const viewData = auth.view;

    // Respect the view's issue restrictions. Without these checks, any
    // visitor who knows the slug + issueId could pull an excluded issue or
    // an issue outside the allowed statuses.
    if (viewData.excluded_issue_ids?.includes(issueId)) {
      return NextResponse.json(
        { error: 'Issue not found' },
        { status: 404 }
      );
    }

    const decryptedToken = await resolveLinearToken(viewData, 'public_views');
    if (!decryptedToken) {
      return NextResponse.json(
        { error: 'Unable to load data - Linear API token not found' },
        { status: 500 }
      );
    }

    // Gate comments and history via GraphQL @include. Keeps the query text
    // static (cacheable, readable) while view settings control the flags.
    const includeComments = (viewData.show_comments ?? false) || (viewData.show_activity ?? false);
    const includeActivity = viewData.show_activity ?? false;

    const query = `
      query IssueDetail($issueId: String!, $includeComments: Boolean!, $includeActivity: Boolean!) {
        issue(id: $issueId) {
          id
          identifier
          title
          description
          priority
          priorityLabel
          estimate
          url
          team {
            id
          }
          project {
            id
          }
          state {
            id
            name
            color
            type
          }
          assignee {
            id
            name
            avatarUrl
          }
          labels {
            nodes {
              id
              name
              color
            }
          }
          createdAt
          updatedAt
          comments @include(if: $includeComments) {
            nodes {
              id
              body
              createdAt
              updatedAt
              user {
                id
                name
                avatarUrl
              }
            }
          }
          history @include(if: $includeActivity) {
            nodes {
              id
              createdAt
              fromState {
                name
                color
              }
              toState {
                name
                color
              }
              fromAssignee {
                name
              }
              toAssignee {
                name
              }
              fromPriority
              toPriority
              actor {
                name
                avatarUrl
              }
            }
          }
        }
      }
    `;

    const response = await linearFetch(decryptedToken, {
        query,
        variables: { issueId, includeComments, includeActivity },
      });

    if (!response.ok) {
      throw new Error(
        `Linear API error: ${response.status} ${response.statusText}`
      );
    }

    const result = (await response.json()) as {
      data?: {
        issue: {
          id: string;
          identifier: string;
          title: string;
          description?: string;
          priority: number;
          priorityLabel: string;
          estimate?: number;
          url: string;
          team?: {
            id: string;
          } | null;
          project?: {
            id: string;
          } | null;
          state: {
            id: string;
            name: string;
            color: string;
            type: string;
          };
          assignee?: {
            id: string;
            name: string;
            avatarUrl?: string;
          };
          labels: {
            nodes: Array<{
              id: string;
              name: string;
              color: string;
            }>;
          };
          createdAt: string;
          updatedAt: string;
          comments?: {
            nodes: Array<{
              id: string;
              body: string;
              createdAt: string;
              updatedAt: string;
              user: {
                id: string;
                name: string;
                avatarUrl?: string;
              };
            }>;
          };
          history?: {
            nodes: Array<{
              id: string;
              createdAt: string;
              fromState?: {
                name: string;
                color: string;
              };
              toState?: {
                name: string;
                color: string;
              };
              fromAssignee?: {
                name: string;
              };
              toAssignee?: {
                name: string;
              };
              fromPriority?: number;
              toPriority?: number;
              actor: {
                name: string;
                avatarUrl?: string;
              } | null;
            }>;
          };
        };
      };
      errors?: Array<{ message: string }>;
    };

    if (result.errors) {
      throw new Error(
        `GraphQL errors: ${result.errors.map((e) => e.message).join(', ')}`
      );
    }

    if (!result.data?.issue) {
      return NextResponse.json(
        { error: 'Issue not found' },
        { status: 404 }
      );
    }

    const issue = result.data.issue;
    // Same rule as the list: a visitor cannot open an issue the view does not show.
    if (!issueBelongsToView(viewData, issue) || !isIssueVisible(viewData, { ...issue, labels: issue.labels.nodes })) {
      return NextResponse.json(
        { error: 'Issue not found' },
        { status: 404 }
      );
    }

    const descriptionsVisible = viewData.show_descriptions !== false;
    const prioritiesVisible = viewData.show_priorities !== false;
    const assigneesVisible = viewData.show_assignees !== false;
    const labelsVisible = viewData.show_labels !== false;
    const comments = issue.comments?.nodes ?? [];
    const history = issue.history?.nodes ?? [];
    const details = await loadPersonalDetails(decryptedToken, viewData, {
      people: [
        issue.assignee?.name,
        ...comments.map((comment) => comment.user?.name),
        ...history.flatMap((change) => [change.actor?.name, change.fromAssignee?.name, change.toAssignee?.name]),
      ],
      texts: [issue.description, ...comments.map((comment) => comment.body)],
    });
    const uploads = linearEndpoint(decryptedToken).uploads;
    const showText = (text: string) =>
      details ? hidePersonalText(text, details) : signPublicFileLinks(text, viewData, uploads);
    const showPerson = <T extends { id?: string; name: string }>(person: T | null | undefined) =>
      details ? hidePerson(person) : person ?? undefined;

    const referenceSourceMarkdown = [
      descriptionsVisible ? issue.description : undefined,
      ...comments.map((comment) => comment.body),
    ]
      .filter((markdown): markdown is string => Boolean(markdown))
      .join('\n\n');

    const referencedIssues = referenceSourceMarkdown
      ? await fetchReferencedIssues(
          decryptedToken,
          extractReferencedIssueIdentifiers(referenceSourceMarkdown, issue.identifier),
          viewData,
          details,
        )
      : {};

    const issueDetail: IssueDetail = {
      id: issue.id,
      identifier: issue.identifier,
      title: details ? hidePersonalText(issue.title, details) : issue.title,
      description: descriptionsVisible && issue.description ? showText(issue.description) : undefined,
      priority: prioritiesVisible ? issue.priority : 0,
      priorityLabel: prioritiesVisible ? issue.priorityLabel : 'No priority',
      estimate: prioritiesVisible ? issue.estimate : undefined,
      url: details ? '' : issue.url,
      state: issue.state,
      assignee: assigneesVisible ? showPerson(issue.assignee) : undefined,
      labels: labelsVisible
        ? issue.labels.nodes.map((label) => details ? { ...label, name: hidePersonalText(label.name, details) } : label)
        : [],
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      comments: comments.map((comment) => ({
        ...comment,
        user: showPerson(comment.user) ?? comment.user,
        body: showText(comment.body),
      })),
      history: history.map((h) => ({
        id: h.id,
        createdAt: h.createdAt,
        fromState: h.fromState,
        toState: h.toState,
        fromAssignee: assigneesVisible ? showPerson(h.fromAssignee) : undefined,
        toAssignee: assigneesVisible ? showPerson(h.toAssignee) : undefined,
        fromPriority: prioritiesVisible ? h.fromPriority : undefined,
        toPriority: prioritiesVisible ? h.toPriority : undefined,
        user: h.actor
          ? showPerson({ name: h.actor.name, avatarUrl: h.actor.avatarUrl })
          : undefined,
      })),
      referencedIssues,
    };

    return NextResponse.json({
      success: true,
      issue: issueDetail,
    });
  } catch (error) {
    console.error('Issue detail API error:', error);
    return NextResponse.json(
      {
        success: false,
        error: 'This issue could not be loaded. Please try again.',
      },
      { status: 500 }
    );
  }
}
