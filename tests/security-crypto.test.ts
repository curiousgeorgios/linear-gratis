import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import {
  createPasswordAccessToken,
  verifyPasswordAccessToken,
} from '../src/lib/access-cookie'
import {
  decryptToken,
  encryptToken,
  isLegacyCiphertext,
} from '../src/lib/encryption'
import {
  decryptTokenV2,
  encryptTokenV2,
  isV2Ciphertext,
} from '../src/lib/encryption-v2'
import {
  createWebhookSignature,
  verifyWebhookSignature,
} from '../src/lib/webhook-signature'
import {
  createDeterministicRandom,
  deterministicText,
} from './helpers/deterministic'

const TEST_ACCESS_SECRET = 'test-only-access-cookie-secret-with-adequate-entropy'
const TEST_ENCRYPTION_SECRET = 'test-only-token-encryption-secret-with-adequate-entropy'
// v1 ciphertexts produced by crypto-js 4.2.0, which wrote the tokens still in
// the database. Frozen here so the reader stays compatible without the library.
const LEGACY = {
  token: 'U2FsdGVkX1/4iO8Mg00QYqQSMrW8pZ8wfSDnX4l25uqeZQdwLc747H5r+QZQNKb0',
  block: 'U2FsdGVkX18F+gAys6nNaBcTH4a3iVnDFCN2wvuW1MZECypnjZUE1LXFyX/kbPCH',
  unicode: 'U2FsdGVkX1++jpafaHIUomRmS0+jBJGL6rTs3BNYSizHq7bbVNR33/b+xWXB1J7fjJp+8SZ+0OvIVPIye+pUnA==',
  long: 'U2FsdGVkX1+sxCxnW5IZzBTo2k6bmkT3fVmqncFfF4zgnafk+QGyfDJhfhnDSJM4QPmZHTs740r23wJCwrocEces3AuD5VrdL3PCKfEl8WDnniMJFCLf5puURoOm5VVyCTiCbz6lhMAL9J+z8T2bDIX8IXd6hUK2ElvMrgkXvHw=',
  empty: 'U2FsdGVkX19eZSI4kLM3/XiGS1IJCvXen5+JnWNhVtg=',
}
let previousAccessSecret: string | undefined
let previousEncryptionSecret: string | undefined

before(() => {
  previousAccessSecret = process.env.ACCESS_COOKIE_SECRET
  previousEncryptionSecret = process.env.ENCRYPTION_KEY
  process.env.ACCESS_COOKIE_SECRET = TEST_ACCESS_SECRET
  process.env.ENCRYPTION_KEY = TEST_ENCRYPTION_SECRET
})

after(() => {
  if (previousAccessSecret === undefined) delete process.env.ACCESS_COOKIE_SECRET
  else process.env.ACCESS_COOKIE_SECRET = previousAccessSecret

  if (previousEncryptionSecret === undefined) delete process.env.ENCRYPTION_KEY
  else process.env.ENCRYPTION_KEY = previousEncryptionSecret
})

function tamper(value: string): string {
  const index = Math.max(0, value.length - 2)
  const replacement = value[index] === 'a' ? 'b' : 'a'
  return `${value.slice(0, index)}${replacement}${value.slice(index + 1)}`
}

describe('password access cookies', () => {
  test('round-trips only for the exact resource and password hash', () => {
    const token = createPasswordAccessToken('view-123', 'bcrypt-hash', 60)

    assert.equal(verifyPasswordAccessToken(token, 'view-123', 'bcrypt-hash'), true)
    assert.equal(verifyPasswordAccessToken(token, 'view-456', 'bcrypt-hash'), false)
    assert.equal(verifyPasswordAccessToken(token, 'view-123', 'different-hash'), false)
  })

  test('rejects missing, expired, malformed, and tampered tokens', () => {
    const valid = createPasswordAccessToken('roadmap-1', 'hash-1', 60)
    const expired = createPasswordAccessToken('roadmap-1', 'hash-1', -1)

    assert.equal(verifyPasswordAccessToken(undefined, 'roadmap-1', 'hash-1'), false)
    assert.equal(verifyPasswordAccessToken('', 'roadmap-1', 'hash-1'), false)
    assert.equal(verifyPasswordAccessToken('not-a-token', 'roadmap-1', 'hash-1'), false)
    assert.equal(verifyPasswordAccessToken(`${valid}.extra`, 'roadmap-1', 'hash-1'), false)
    assert.equal(verifyPasswordAccessToken(tamper(valid), 'roadmap-1', 'hash-1'), false)
    assert.equal(verifyPasswordAccessToken(expired, 'roadmap-1', 'hash-1'), false)
  })

  test('metamorphic fuzzing binds every token to both inputs', () => {
    const next = createDeterministicRandom(0xacce55)

    for (let index = 0; index < 1_000; index += 1) {
      const resourceId = `resource-${deterministicText(next, 12)}`
      const passwordHash = `hash-${deterministicText(next, 48)}`
      const token = createPasswordAccessToken(resourceId, passwordHash, 120)

      assert.equal(verifyPasswordAccessToken(token, resourceId, passwordHash), true)
      assert.equal(verifyPasswordAccessToken(token, `${resourceId}-other`, passwordHash), false)
      assert.equal(verifyPasswordAccessToken(token, resourceId, `${passwordHash}-other`), false)
      assert.equal(verifyPasswordAccessToken(tamper(token), resourceId, passwordHash), false)
    }
  })
})

describe('token encryption', () => {
  test('v2 encryption round-trips UTF-8 values and uses a fresh IV', async () => {
    const values = [
      'lin_api_test_token',
      'Unicode token: café ☕ 日本語',
      'x'.repeat(4_096),
    ]

    for (const value of values) {
      const first = await encryptTokenV2(value)
      const second = await encryptToken(value)

      assert.equal(isV2Ciphertext(first), true)
      assert.equal(isLegacyCiphertext(first), false)
      assert.notEqual(first, second)
      assert.equal(await decryptTokenV2(first), value)
      assert.equal(await decryptToken(second), value)
    }
  })

  test('authenticates ciphertext and rejects truncation or tampering', async () => {
    const encrypted = await encryptTokenV2('sensitive-token')

    await assert.rejects(() => decryptTokenV2('legacy-ciphertext'), /Not a v2 ciphertext/)
    await assert.rejects(() => decryptTokenV2('v2:AA=='), /truncated/)
    await assert.rejects(() => decryptTokenV2(tamper(encrypted)))
    await assert.rejects(() => encryptTokenV2(''), /Plaintext cannot be empty/)
  })

  test('keeps legacy ciphertext readable for lazy migration', async () => {
    assert.equal(isLegacyCiphertext(LEGACY.token), true)
    assert.equal(await decryptToken(LEGACY.token), 'legacy-linear-token')
    assert.equal(await decryptToken(LEGACY.block), 'exactly-16-bytes')
  })

  test('reads legacy ciphertext written with other keys and text', async () => {
    const key = process.env.ENCRYPTION_KEY
    try {
      process.env.ENCRYPTION_KEY = 'p\u00e4ssphrase-\u{1f511}'
      assert.equal(await decryptToken(LEGACY.unicode), 'Unicode token: caf\u00e9 \u2615 \u65e5\u672c\u8a9e')
      process.env.ENCRYPTION_KEY = 'k'
      assert.equal(await decryptToken(LEGACY.long), 'x'.repeat(100))
    } finally {
      process.env.ENCRYPTION_KEY = key
    }
  })

  test('rejects damaged, empty or unreadable legacy ciphertext', async () => {
    const bytes = Buffer.from(LEGACY.token, 'base64')
    for (const damaged of [
      LEGACY.empty,
      'not-a-ciphertext',
      '',
      bytes.subarray(0, 16).toString('base64'),
      bytes.subarray(0, bytes.length - 1).toString('base64'),
      Buffer.concat([Buffer.from('Unsalted'), bytes.subarray(8)]).toString('base64'),
    ]) {
      await assert.rejects(() => decryptToken(damaged), /Failed to decrypt token/, damaged)
    }

    const key = process.env.ENCRYPTION_KEY
    try {
      process.env.ENCRYPTION_KEY = 'some-other-key'
      await assert.rejects(() => decryptToken(LEGACY.token), /Failed to decrypt token/)
      delete process.env.ENCRYPTION_KEY
      await assert.rejects(() => decryptToken(LEGACY.token), /Failed to decrypt token/)
    } finally {
      process.env.ENCRYPTION_KEY = key
    }
  })
})

describe('webhook signatures', () => {
  test('accepts the exact signature among comma-separated candidates', () => {
    const body = JSON.stringify({ event: 'feedback.created', id: 'feedback-1' })
    const signature = createWebhookSignature(body, 'webhook-secret')

    assert.match(signature, /^sha256=[a-f0-9]{64}$/)
    assert.equal(verifyWebhookSignature(body, 'webhook-secret', signature), true)
    assert.equal(
      verifyWebhookSignature(body, 'webhook-secret', `sha256=bad, ${signature}, sha256=also-bad`),
      true,
    )
    assert.equal(verifyWebhookSignature(body, 'webhook-secret', null), false)
  })

  test('is sensitive to body and secret changes over fuzzed payloads', () => {
    const next = createDeterministicRandom(0x51a7e)

    for (let index = 0; index < 1_000; index += 1) {
      const body = deterministicText(next, 64)
      const secret = deterministicText(next, 48)
      const signature = createWebhookSignature(body, secret)

      assert.equal(verifyWebhookSignature(body, secret, signature), true)
      assert.equal(verifyWebhookSignature(`${body}.`, secret, signature), false)
      assert.equal(verifyWebhookSignature(body, `${secret}.`, signature), false)
      assert.equal(verifyWebhookSignature(body, secret, tamper(signature)), false)
    }
  })
})
