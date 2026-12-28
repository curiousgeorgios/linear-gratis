// Server only. Some deployments keep issues in another service that offers
// Linear's GraphQL API. LINEAR_API_ENDPOINTS maps connection or user ids to
// that service. Everyone else keeps using Linear.
//
// The secret is a JSON array:
// [{ "ids": ["<connection or user id>"], "url": "https://example.com/graphql",
//    "uploads": "https://example.com/files", "token": "..." }]
//
// A token selects its own server, so a token can never reach the wrong one.

import * as z from 'zod'

export const LINEAR_API_URL = 'https://api.linear.app/graphql'
export const LINEAR_UPLOADS_URL = 'https://uploads.linear.app'

const httpsUrl = z.url({ protocol: /^https$/ }).transform((url) => url.replace(/\/+$/, ''))
const endpointsSchema = z.array(z.object({
  ids: z.array(z.string().min(1)).min(1),
  url: httpsUrl,
  uploads: httpsUrl.default(LINEAR_UPLOADS_URL),
  token: z.string().trim().min(1),
}))

type Endpoint = z.infer<typeof endpointsSchema>[number]

let cached: { source: string; endpoints: Endpoint[] } | undefined

function endpoints(): Endpoint[] {
  const source = process.env.LINEAR_API_ENDPOINTS ?? ''
  if (cached?.source === source) return cached.endpoints

  let parsed: Endpoint[] = []
  if (source) {
    try {
      parsed = endpointsSchema.parse(JSON.parse(source))
    } catch {
      // Never log the value: it holds tokens.
      console.error(JSON.stringify({ event: 'linear.endpoints.invalid', level: 'error' }))
    }
  }
  cached = { source, endpoints: parsed }
  return parsed
}

/** The token configured for any of these connection or user ids. */
export function configuredLinearToken(...ids: Array<string | null | undefined>): string | null {
  return endpoints().find((endpoint) => ids.some((id) => id && endpoint.ids.includes(id)))?.token ?? null
}

export function linearEndpoint(token: string): { url: string; uploads: string } {
  return endpoints().find((endpoint) => endpoint.token === token.trim())
    ?? { url: LINEAR_API_URL, uploads: LINEAR_UPLOADS_URL }
}

/** Configured services honour Idempotency-Key, so repeating a request cannot create a duplicate. Linear does not. */
export function supportsIdempotency(token: string): boolean {
  return linearEndpoint(token).url !== LINEAR_API_URL
}

export function configuredUploadUrls(): string[] {
  return [...new Set([LINEAR_UPLOADS_URL, ...endpoints().map((endpoint) => endpoint.uploads)])]
}

export function linearFetch(
  token: string,
  body: { query: string; variables?: Record<string, unknown> },
  options: { idempotencyKey?: string; signal?: AbortSignal } = {},
): Promise<Response> {
  return fetch(linearEndpoint(token).url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: token.trim(),
      ...(options.idempotencyKey ? { 'Idempotency-Key': options.idempotencyKey } : {}),
    },
    body: JSON.stringify(body),
    ...(options.signal ? { signal: options.signal } : {}),
  })
}
