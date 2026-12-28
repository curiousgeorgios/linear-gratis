// Server only. Removes personal details from what a public view shows:
// email addresses, phone numbers, attachments and the names of people the
// source knows about. A name that only ever appears in free text cannot be
// recognised, so new issues should also be reviewed before they are shown.
//
// Visitors can submit text, so every repeat in these patterns has a limit.
// Without one, a long crafted description could keep the server busy.

import { configuredUploadUrls, linearFetch } from '@/lib/linear-endpoint'
import { fetchLinearIssues, type LinearIssue } from '@/lib/linear'
import { isAwaitingReview } from '@/lib/public-view-visibility'
import type { PublicView } from '@/lib/supabase'

const HIDDEN_NAME = 'Team member'
const NAME = '[name hidden]'
const EMAIL = '[email hidden]'
const PHONE = '[phone hidden]'
const CONTACT = '[contact hidden]'
const ATTACHMENT = '[attachment hidden]'
const LINK = '[link hidden]'

// First names that are also everyday words are hidden only as part of a full name.
const EVERYDAY_WORDS = new Set([
  'april', 'art', 'august', 'bill', 'chase', 'dawn', 'drew', 'faith', 'frank', 'grace', 'grant', 'guy', 'hope',
  'jack', 'joy', 'june', 'mark', 'may', 'miles', 'pat', 'penny', 'ray', 'rich', 'rob', 'rose', 'sage', 'sue',
  'summer', 'team', 'will',
])

const EMAIL_PATTERN = /[\p{L}\p{N}!#$%&'*+/=?^_`{|}~.\\-]{1,64}(?:@|%40|&#64;|&#x40;)[\p{L}\p{N}_-]{1,63}(?:\.[\p{L}\p{N}_-]{1,63}){1,8}/giu
const EMAIL_WRAPPER = /<(?:mailto:)?\[email hidden\][^\s<>]{0,200}>/gi
// Ids and dates come first so they are recognised and kept, rather than read as phone numbers.
const KEPT_OR_PHONE = /(?<![\p{L}\p{N}$])(?:([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}|\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.](?:19|20)\d{2})(?!\d)|[+(]?\d(?:[ \t\u00a0().-]{0,3}\d){7,14})(?![\p{L}\p{N}])/giu
const MARKDOWN_LINK = /(!?)\[((?:\\.|[^[\]\\]){0,300})\]\([ \t]{0,10}(<[^<>\n]{0,1000}>|[^)\s]{1,1000})(?:[ \t][^)\n]{0,300})?\)/g
const OTHER_IMAGE = /!\[[^\n]{0,300}?\](?:\([^()\n]{0,1000}\)|\[[^[\]\n]{0,300}\])/g
const REPORTER_LINE = /^([ \t]{0,20}(?:[-*+][ \t]{1,10})?(?:\*\*|__)?(?:submitted by|reported by|reporter|requested by|respondent|contact name|full name)(?:\*\*|__)?[ \t]{0,10}:(?:\*\*|__)?[ \t]{0,10})(\S.*)$/gim
const SIGNED_LINE = /(\*\*(?:Client answers|Showcase review: [^*\n]{1,100})\*\*(?: from| by) )([^\n]{1,200}?)(?=\.?[ \t]{0,10}(?:\n|$))/g
const CONTACT_LINK = /\b(?:mailto|tel|sms|callto|facetime|whatsapp):|\b(?:wa\.me|whatsapp\.com)\b/i
// Links often contain long ids, so only forms that are clearly a person's number count there.
const PHONE_IN_LINK = /(?<!\d)(?:\+|%2B)\d{8,15}(?!\d)|(?<!\d)(?:61|0)[2-478]\d{8}(?!\d)/i
const LINEAR_ISSUE_TITLE = /(https?:\/\/linear\.app\/[\w-]{1,100}\/issue\/[a-z0-9]{1,20}-\d{1,10})\/[^\s)>"'\]]{1,500}/gi
const LINKS = /(\]\([^()\n]{0,1000}\)|<https?:[^<>\s]{0,1000}>|https?:\/\/[^\s)>]{1,2000})/g
// Two to four capitalised words, so an ordinary sentence is not taken for a name.
const FULL_NAME = /^\p{Lu}[\p{L}'’.-]{0,30}(?: (?:(?:de|da|van|von|der|den|di|la|le|bin|al) ){0,2}\p{Lu}[\p{L}'’.-]{0,30}){1,3}$/u
// Feedback submissions describe their sender here, including a copy of the whole request.
const SENDER_SECTION = /^## (?:Reporter|Raw Payload)\s*$/i
const SENDER_NAME = /^- Name: (.{1,200})$/

export type PersonalDetails = { names: RegExp | null }

type PrivacyView = Pick<
  PublicView,
  'project_id' | 'team_id' | 'hide_personal_details' | 'hidden_names' | 'review_issues_after' | 'published_label_id'
>

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Separates what a submission says from the sections about who sent it. */
function splitSenderSections(text: string): { shown: string; names: string[] } {
  const lines = text.split('\n')
  const names: string[] = []
  let aboutSender = false
  const shown = lines.filter((line) => {
    if (line.startsWith('## ')) aboutSender = SENDER_SECTION.test(line)
    const name = aboutSender && SENDER_NAME.exec(line)?.[1]
    if (name) names.push(name)
    return !aboutSender
  })
  return { shown: shown.length === lines.length ? text : shown.join('\n').trimEnd(), names }
}

function namesInText(text: string | null | undefined): string[] {
  if (!text) return []
  const lines = [...text.matchAll(REPORTER_LINE), ...text.matchAll(SIGNED_LINE)].map((match) => match[2])
  // One word alone is not enough: visitors can write these lines too. The sender's own section is
  // removed either way, and the view's settings can list any other name to hide.
  return [...lines, ...splitSenderSections(text).names]
    .map((name) => name
      .replace(MARKDOWN_LINK, ' ').replace(EMAIL_PATTERN, ' ')
      .replace(/[<>()[\]*_]|mailto:/g, ' ').replace(/\s+/g, ' ').trim())
    .filter((name) => FULL_NAME.test(name))
}

/** Builds one matcher from people's names and any sender named in the given text. */
export function collectPersonalDetails(
  people: Array<string | null | undefined>,
  texts: Array<string | null | undefined>,
): PersonalDetails {
  const names = new Set<string>()
  for (const person of [...people, ...texts.flatMap(namesInText)]) {
    const name = person?.replace(/\s+/g, ' ').trim()
    if (!name || name.length > 80 || !/\p{L}{2}/u.test(name)) continue
    names.add(name)
    for (const part of name.split(' ')) {
      const usable = part.length >= 3 && !EVERYDAY_WORDS.has(part.toLowerCase()) && /^[\p{L}'’-]+$/u.test(part)
      if (usable) names.add(part)
    }
  }
  if (names.size === 0) return { names: null }

  const alternatives = [...names]
    .sort((left, right) => right.length - left.length)
    .map((name) => escapeRegExp(name).replace(/ /g, '\\s{1,10}'))
  return { names: new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join('|')})(?![\\p{L}\\p{N}])`, 'giu') }
}

function uploadPattern(): RegExp {
  const hosts = [...configuredUploadUrls(), 'https://public.linear.app'].map((url) => escapeRegExp(url.replace(/^https?:/, '')))
  return new RegExp(`https?:(?:${hosts.join('|')})/[^\\s)>"']{1,2000}`, 'gi')
}

export function hidePersonalText(text: string, details: PersonalDetails): string {
  const uploads = uploadPattern()
  const hideName = (value: string) => details.names ? value.replace(details.names, NAME) : value
  const isAttachment = (image: string, label: string, target: string) =>
    Boolean(image) || target.startsWith('/') || target.search(uploads) >= 0 ||
    /\/(?:files|uploads|attachments)\//i.test(target) || /^attachment\b/i.test(label)

  const cleaned = splitSenderSections(text).shown
    .replace(REPORTER_LINE, `$1${NAME}`)
    .replace(MARKDOWN_LINK, (match, image: string, label: string, target: string) => {
      const url = target.replace(/^<|>$/g, '')
      if (CONTACT_LINK.test(url)) return CONTACT
      return isAttachment(image, label, url) ? ATTACHMENT : match
    })
    .replace(OTHER_IMAGE, ATTACHMENT)
    .replace(/!\[/g, '[')
    .replace(/<img\b[^<>]{0,2000}>/gi, ATTACHMENT)
    .replace(uploads, ATTACHMENT)
    .replace(LINEAR_ISSUE_TITLE, '$1')
    .replace(EMAIL_PATTERN, EMAIL)
    .replace(EMAIL_WRAPPER, EMAIL)

  // A link is kept whole or removed whole: changing part of an address breaks it.
  return cleaned
    .split(LINKS)
    .map((part, index) => {
      if (index % 2 === 0) return hideName(part.replace(KEPT_OR_PHONE, (match, kept?: string) => kept ? match : PHONE))
      const words = readable(part)
      const personal = /linear\.app\/[^/]{1,100}\/profiles\//i.test(part) || CONTACT_LINK.test(part) || PHONE_IN_LINK.test(part) || (details.names && words.search(details.names) >= 0)
      if (!personal) return part
      return part.startsWith('](') ? `] ${LINK}` : LINK
    })
    .join('')
    .replace(/(?:\[name hidden\]\s{1,10}){1,10}\[name hidden\]/g, NAME)
}

function readable(link: string): string {
  let decoded = link
  try { decoded = decodeURIComponent(link) } catch { /* Not every link is valid encoding. */ }
  return decoded.replace(/[^\p{L}\p{N}'’]+/gu, ' ')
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

/** Reads every page of a list of people or teams. Throws, because a missing page would leave names on show. */
async function readAll<T>(token: string, query: string, id: string, select: (data: unknown) => Connection<T> | undefined) {
  const nodes: T[] = []
  let after: string | null = null
  for (let page = 0; page < 40; page++) {
    const response = await linearFetch(token, { query, variables: { id, after } })
    const result = response.ok ? await response.json() as { data?: unknown; errors?: unknown[] } : {}
    const connection = result.data && !result.errors ? select(result.data) : undefined
    if (!connection) break
    nodes.push(...connection.nodes)
    if (!connection.pageInfo.hasNextPage) return nodes
    after = connection.pageInfo.endCursor
  }
  throw new Error('Unable to check which names to hide')
}

type Connection<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }
type Member = { name: string; displayName: string }

/** Everyone who has or had access to the view's team or project. */
async function fetchViewPeople(token: string, view: Pick<PublicView, 'project_id' | 'team_id'>): Promise<string[]> {
  const teamIds = view.project_id
    ? (await readAll<{ id: string }>(token, `query ViewProjectTeams($id: String!, $after: String) {
        project(id: $id) { teams(first: 50, after: $after) { nodes { id } pageInfo { hasNextPage endCursor } } }
      }`, view.project_id, (data) => (data as { project?: { teams: Connection<{ id: string }> } }).project?.teams)).map((team) => team.id)
    : view.team_id ? [view.team_id] : []

  const teams = await Promise.all(teamIds.map((id) => readAll<Member>(token, `query ViewTeamPeople($id: String!, $after: String) {
    team(id: $id) {
      members(first: 250, after: $after, includeDisabled: true) { nodes { name displayName } pageInfo { hasNextPage endCursor } }
    }
  }`, id, (data) => (data as { team?: { members: Connection<Member> } }).team?.members)))
  return teams.flat().flatMap((member) => [member.name, member.displayName])
}

/**
 * What to hide on this view, or null when it hides nothing. Every page of a
 * view needs the same names, so a single issue is checked against the people
 * named on the whole board. Pass `issues` when every issue is already loaded.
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

  // Text counts only once an issue is approved. Otherwise anyone could submit an
  // issue "from" a common phrase and blank that phrase out across the board.
  const approved = loaded.issues.filter((issue) => !isAwaitingReview(view, issue))
  return collectPersonalDetails(
    [...members, ...(view.hidden_names ?? []), ...(extra.people ?? []), ...loaded.issues.map((issue) => issue.assignee?.name)],
    [...approved.map((issue) => issue.description), ...(extra.texts ?? [])],
  )
}
