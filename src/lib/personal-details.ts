// Server only. Removes personal details from what a public view shows:
// email addresses, phone numbers, attachments and the names of people the
// source knows about. A name that only ever appears in free text cannot be
// recognised, so new issues should also be reviewed before they are shown.

import { linearFetch } from '@/lib/linear-endpoint'
import { fetchLinearIssues, type LinearIssue } from '@/lib/linear'
import type { PublicView } from '@/lib/supabase'

const HIDDEN_NAME = 'Team member'
const NAME = '[name hidden]'
const EMAIL = '[email hidden]'
const PHONE = '[phone hidden]'
const ATTACHMENT = '[attachment hidden]'

// First names that are also everyday words are hidden only as part of a full name.
const EVERYDAY_WORDS = new Set([
  'april', 'art', 'august', 'bill', 'chase', 'dawn', 'drew', 'faith', 'frank', 'grace', 'grant', 'guy', 'hope',
  'jack', 'joy', 'june', 'mark', 'may', 'miles', 'pat', 'penny', 'ray', 'rich', 'rob', 'rose', 'sage', 'sue',
  'summer', 'team', 'will',
])

const EMAIL_PATTERN = /[\w.!#$%&'*+/=?^`{|}~-]+(?:@|%40|&#64;)[\w-]+(?:\.[\w-]+)+/gi
const PHONE_PATTERN = /(?<![\w/.-])(?:\+\d{1,3}[ -]?(?:\(0\))?|\(?0)[2-9]\)?(?:[ -]?\d){7,9}(?![\w/-])/g
const MARKDOWN_LINK = /(!?)\[((?:\\.|[^\]\\])*)\]\(\s*(<[^>\n]*>|[^)\s]+)(?:\s+"[^"\n]*")?\s*\)/g
const REPORTER_LINE = /^(\s*(?:[-*+]\s+)?(?:\*\*|__)?(?:submitted by|reported by|reporter|requested by|respondent|contact name|full name)(?:\*\*|__)?\s*:(?:\*\*|__)?\s*)(\S.*)$/gim
const SIGNED_LINE = /(\*\*(?:Client answers|Showcase review: [^*\n]+)\*\*(?: from| by) )([^\n]+?)(?=\.?\s*(?:\n|$))/g

export type PersonalDetails = { names: RegExp | null }

type PrivacyView = Pick<PublicView, 'project_id' | 'team_id' | 'hide_personal_details' | 'hidden_names'>

function isAttachment(image: string, target: string): boolean {
  if (image) return true
  return /^(?:https?:\/\/uploads\.linear\.app\/|\/)/i.test(target) || /\/(?:files|uploads|attachments)\//i.test(target)
}

function reporterNames(text: string | null | undefined): string[] {
  if (!text) return []
  return [...text.matchAll(REPORTER_LINE), ...text.matchAll(SIGNED_LINE)].map((match) =>
    match[2].replace(MARKDOWN_LINK, ' ').replace(EMAIL_PATTERN, ' ').replace(/[<>()[\]*_]|mailto:/g, ' ').trim())
}

/** Builds one matcher from people's names and any reporter named in the given text. */
export function collectPersonalDetails(
  people: Array<string | null | undefined>,
  texts: Array<string | null | undefined>,
): PersonalDetails {
  const names = new Set<string>()
  for (const person of [...people, ...texts.flatMap(reporterNames)]) {
    const name = person?.replace(/\s+/g, ' ').trim()
    if (!name || name.length > 80 || !/\p{L}{2}/u.test(name)) continue
    names.add(name)
    const parts = name.split(' ')
    for (const part of parts) {
      const usable = part.length >= 3 && !EVERYDAY_WORDS.has(part.toLowerCase()) && /^[\p{L}'’-]+$/u.test(part)
      if (usable) names.add(part)
    }
  }
  if (names.size === 0) return { names: null }

  const alternatives = [...names]
    .sort((left, right) => right.length - left.length)
    .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'))
  return { names: new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`, 'giu') }
}

export function hidePersonalText(text: string, details: PersonalDetails): string {
  const cleaned = text
    .replace(REPORTER_LINE, `$1${NAME}`)
    .replace(MARKDOWN_LINK, (match, image: string, label: string, target: string) => {
      const url = target.replace(/^<|>$/g, '')
      if (/^mailto:|^tel:/i.test(url)) return EMAIL
      return isAttachment(image, url) ? ATTACHMENT : match
    })
    .replace(/<img\b[^>]*>/gi, ATTACHMENT)
    .replace(/https?:\/\/uploads\.linear\.app\/[^\s)>"']+/gi, ATTACHMENT)
    .replace(/<?(?:mailto:)?([^\s<>]*(?:@|%40|&#64;)[^\s<>]*)>/gi, (match, address: string) =>
      address.replace(EMAIL_PATTERN, '') === address ? match : EMAIL)
    .replace(EMAIL_PATTERN, EMAIL)
    .replace(PHONE_PATTERN, PHONE)
  if (!details.names) return cleaned

  // Leave link targets alone: changing part of an address breaks the link.
  return cleaned
    .split(/(\]\([^)\n]*\)|<https?:[^>\s]*>|https?:\/\/[^\s)>]+)/g)
    .map((part, index) => index % 2 ? part : part.replace(details.names!, NAME))
    .join('')
    .replace(/(?:\[name hidden\]\s+)+\[name hidden\]/g, NAME)
}

/** Keeps the opaque id, which other tools match on, and drops everything that identifies the person. */
export function hidePerson<T extends { id?: string; name: string }>(person: T): T
export function hidePerson<T extends { id?: string; name: string }>(person: T | null | undefined): T | undefined
export function hidePerson<T extends { id?: string; name: string }>(person: T | null | undefined): T | undefined {
  if (!person) return undefined
  return {
    ...(person.id === undefined ? {} : { id: person.id }),
    name: HIDDEN_NAME,
    ...('displayName' in person ? { displayName: HIDDEN_NAME } : {}),
  } as T
}

/** Everyone with access to the view's team or project. Throws, so a failure never shows unredacted text. */
async function fetchViewPeople(
  token: string,
  view: Pick<PublicView, 'project_id' | 'team_id'>,
): Promise<string[]> {
  type Members = { members: { nodes: Array<{ name: string; displayName: string }> } }
  const response = view.project_id
    ? await linearFetch(token, {
        query: `query ViewProjectPeople($id: String!) {
          project(id: $id) { teams(first: 10) { nodes { members(first: 100) { nodes { name displayName } } } } }
        }`,
        variables: { id: view.project_id },
      })
    : await linearFetch(token, {
        query: `query ViewTeamPeople($id: String!) {
          team(id: $id) { members(first: 250) { nodes { name displayName } } }
        }`,
        variables: { id: view.team_id },
      })
  const result = (await response.json()) as {
    data?: { team?: Members | null; project?: { teams: { nodes: Members[] } } | null }
    errors?: unknown[]
  }
  if (!response.ok || result.errors || !result.data) throw new Error('Unable to check which names to hide')

  const teams = result.data.project?.teams.nodes ?? (result.data.team ? [result.data.team] : [])
  return teams.flatMap((team) => team.members.nodes.flatMap((member) => [member.name, member.displayName]))
}

/**
 * What to hide on this view, or null when it hides nothing. Every page of a
 * view needs the same names, so a single issue is checked against the people
 * named on the whole board. Pass `issues` when they are already loaded.
 */
export async function loadPersonalDetails(
  token: string,
  view: PrivacyView,
  extra: { issues?: LinearIssue[]; people?: Array<string | null | undefined>; texts?: Array<string | null | undefined> } = {},
): Promise<PersonalDetails | null> {
  if (!view.hide_personal_details) return null

  const [members, loaded] = await Promise.all([
    fetchViewPeople(token, view),
    extra.issues
      ? { success: true as const, issues: extra.issues }
      : fetchLinearIssues(token, { projectId: view.project_id || undefined, teamId: view.team_id || undefined }),
  ])
  if (!loaded.success) throw new Error('Unable to check which names to hide')

  return collectPersonalDetails(
    [...members, ...(view.hidden_names ?? []), ...(extra.people ?? []), ...loaded.issues.map((issue) => issue.assignee?.name)],
    [...loaded.issues.map((issue) => issue.description), ...(extra.texts ?? [])],
  )
}
