import assert from 'node:assert/strict'
import { afterEach, beforeEach, describe, test } from 'node:test'
import {
  LINEAR_API_URL, LINEAR_UPLOADS_URL, configuredLinearToken, configuredUploadUrls, linearEndpoint, linearFetch, supportsIdempotency,
} from '../src/lib/linear-endpoint'

const originalFetch = globalThis.fetch
const originalError = console.error
const custom = { ids: ['connection-1', 'user-1'], url: 'https://issues.example.org/graphql/', uploads: 'https://issues.example.org/files/', token: 'custom-token' }

beforeEach(() => { process.env.LINEAR_API_ENDPOINTS = JSON.stringify([custom]) })
afterEach(() => {
  delete process.env.LINEAR_API_ENDPOINTS
  globalThis.fetch = originalFetch
  console.error = originalError
})

describe('custom Linear API address', () => {
  test('applies only to the listed connections and users', () => {
    assert.equal(configuredLinearToken('connection-1', null), 'custom-token')
    assert.equal(configuredLinearToken(undefined, 'user-1'), 'custom-token')
    assert.equal(configuredLinearToken('connection-2', 'user-2', null), null)
    assert.deepEqual(linearEndpoint(' custom-token '), { ...custom, url: 'https://issues.example.org/graphql', uploads: 'https://issues.example.org/files' })
    assert.deepEqual(linearEndpoint('lin_api_other'), { url: LINEAR_API_URL, uploads: LINEAR_UPLOADS_URL })
    assert.deepEqual(configuredUploadUrls(), [LINEAR_UPLOADS_URL, 'https://issues.example.org/files'])
    assert.equal(supportsIdempotency('custom-token'), true)
    assert.equal(supportsIdempotency('lin_api_other'), false)
  })

  test('sends each token only to its own server', async () => {
    const sent: Array<[string, string | null, string | null]> = []
    globalThis.fetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers)
      sent.push([String(url), headers.get('Authorization'), headers.get('Idempotency-Key')])
      return Response.json({ data: {} })
    }) as typeof fetch
    await linearFetch('custom-token', { query: '{ viewer { id } }' }, { idempotencyKey: 'once' })
    await linearFetch('lin_api_other', { query: '{ viewer { id } }' }, { signal: AbortSignal.timeout(1000) })
    assert.deepEqual(sent, [
      ['https://issues.example.org/graphql', 'custom-token', 'once'],
      [LINEAR_API_URL, 'lin_api_other', null],
    ])
  })

  test('refuses an unsafe or broken setting without logging it', () => {
    const logged: string[] = []
    console.error = (...values: unknown[]) => { logged.push(values.join(' ')) }
    for (const value of ['{', JSON.stringify([{ ...custom, url: 'http://issues.example.org' }]), JSON.stringify([{ ...custom, ids: [] }])]) {
      process.env.LINEAR_API_ENDPOINTS = value
      assert.equal(configuredLinearToken('connection-1'), null)
    }
    assert.equal(logged.length, 3)
    assert.doesNotMatch(logged.join(), /custom-token|issues\.example/)
  })
})
