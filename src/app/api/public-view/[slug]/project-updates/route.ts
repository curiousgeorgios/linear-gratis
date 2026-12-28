import { NextRequest, NextResponse } from 'next/server'
import { resolveLinearToken } from '@/lib/linear-connection'
import { authorisePublicView } from '@/lib/public-view-auth'
import { signPublicFileLinks } from '@/lib/public-file-links'
import { linearEndpoint, linearFetch } from '@/lib/linear-endpoint'
import { hidePerson, hidePersonalText, loadPersonalDetails } from '@/lib/personal-details'

interface RouteContext {
  params: Promise<{
    slug: string
  }>
}

export async function GET(
  request: NextRequest,
  context: RouteContext
) {
  try {
    const { slug } = await context.params

    // Auth first: is_active + expiry + password cookie.
    const auth = await authorisePublicView(slug, request)
    if (!auth.ok) return auth.response
    const view = auth.view

    if (view.show_project_updates === false) {
      return NextResponse.json(
        { error: 'Project updates are disabled for this view' },
        { status: 403 }
      )
    }

    // Check if this view has a project
    if (!view.project_id) {
      return NextResponse.json(
        { error: 'This view is not associated with a project' },
        { status: 400 }
      )
    }

    const decryptedToken = await resolveLinearToken(view, 'public_views')
    if (!decryptedToken) {
      return NextResponse.json(
        { error: 'Linear API token not found' },
        { status: 500 }
      )
    }

    // Fetch project updates from Linear
    const query = `
      query ProjectUpdates($projectId: String!) {
        project(id: $projectId) {
          id
          name
          progress
          state
          projectUpdates(first: 50) {
            nodes {
              id
              body
              createdAt
              editedAt
              health
              user {
                id
                name
                displayName
                avatarUrl
              }
              diffMarkdown
              isDiffHidden
              project {
                id
                name
                progress
                state
              }
            }
          }
        }
      }
    `

    const response = await linearFetch(decryptedToken, {
        query,
        variables: { projectId: view.project_id }
      })

    if (!response.ok) {
      const errorText = await response.text()
      console.error('Linear API error response:', errorText)
      throw new Error(`Linear API error: ${response.status} - ${errorText}`)
    }

    const result = await response.json() as {
      data?: {
        project: {
          id: string
          name: string
          progress: number
          state: string
          projectUpdates: {
            nodes: Array<{
              id: string
              body: string
              createdAt: string
              editedAt?: string
              health: string
              user: {
                id: string
                name: string
                displayName: string
                avatarUrl?: string
              }
              diffMarkdown?: string
              isDiffHidden: boolean
              project: {
                id: string
                name: string
                progress: number
                state: string
              }
            }>
          }
        }
      }
      errors?: Array<{ message: string }>
    }

    if (result.errors) {
      throw new Error(`GraphQL errors: ${result.errors.map(e => e.message).join(', ')}`)
    }

    if (!result.data?.project) {
      throw new Error('No data returned from Linear API')
    }

    const { projectUpdates, ...project } = result.data.project
    const updates = projectUpdates.nodes
    const details = await loadPersonalDetails(decryptedToken, view, {
      people: updates.flatMap((update) => [update.user?.name, update.user?.displayName]),
      texts: updates.map((update) => update.body),
    })
    const uploads = linearEndpoint(decryptedToken).uploads
    const showText = (text: string) =>
      details ? hidePersonalText(text, details) : signPublicFileLinks(text, view, uploads)

    return NextResponse.json({
      success: true,
      project,
      updates: updates.map((update) => ({
        ...update,
        user: details ? hidePerson(update.user) : update.user,
        body: showText(update.body),
        diffMarkdown: update.diffMarkdown && !update.isDiffHidden
          ? showText(update.diffMarkdown)
          : undefined,
      }))
    })

  } catch (error) {
    console.error('Project updates API error:', error)
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error occurred'
      },
      { status: 500 }
    )
  }
}
