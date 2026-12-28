import assert from 'node:assert/strict'
import { afterEach, describe, test } from 'node:test'
import { uploadFileToLinear } from '../src/lib/linear-file-upload'

const originalFetch = globalThis.fetch
afterEach(() => { globalThis.fetch = originalFetch })

const image = new File(['hello'], 'shot.png', { type: 'image/png' })
const slot = { uploadUrl: 'https://storage.example.test/put', assetUrl: 'https://uploads.linear.app/a/b', headers: [{ key: 'x-goog-meta', value: 'yes' }] }
const reply = (fileUpload: unknown) => () => Response.json({ data: { fileUpload } })

async function upload(request: () => Response, put: (init?: RequestInit) => Response = () => new Response()) {
  globalThis.fetch = (async (_url: RequestInfo | URL, init?: RequestInit) => init?.method === 'PUT' ? put(init) : request()) as typeof fetch
  return uploadFileToLinear('test-token', image)
}

describe('uploading a file', () => {
  test('sends the file with the headers Linear asked for', async () => {
    let headers = new Headers()
    const result = await upload(reply({ success: true, uploadFile: slot }), (init) => {
      headers = new Headers(init?.headers)
      return new Response()
    })
    assert.deepEqual(result, { success: true, assetUrl: slot.assetUrl })
    assert.equal(headers.get('x-goog-meta'), 'yes')
    assert.equal(headers.get('content-type'), 'image/png')
  })

  test('explains each way it can fail', async () => {
    const failures: Array<[() => Response, RegExp, (() => Response)?]> = [
      [() => new Response('', { status: 401 }), /request failed: 401/],
      [() => Response.json({ errors: [{ message: 'too large' }] }), /too large/],
      [reply({ success: true, uploadFile: null }), /did not return an upload URL/],
      [reply({ success: true, uploadFile: slot }), /file upload failed: 500/, () => new Response('', { status: 500 })],
    ]
    for (const [request, message, put] of failures) {
      const result = await upload(request, put)
      assert.ok(!result.success)
      assert.match(result.error, message)
    }
  })
})
