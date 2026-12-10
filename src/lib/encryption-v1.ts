// Read-only support for "v1" ciphertexts, written by crypto-js before
// encryption-v2 existed. The format is OpenSSL's passphrase encryption:
// base64("Salted__" + 8-byte salt + AES-256-CBC ciphertext), with the key and
// IV derived from the passphrase and salt by one round of MD5 (EVP_BytesToKey).
//
// That derivation is weak, so nothing here encrypts. Delete this file once no
// stored token lacks the "v2:" prefix.

import { createDecipheriv, createHash } from 'node:crypto'

const HEADER = 'Salted__'
const SALT_END = HEADER.length + 8
const KEY_LENGTH = 32
const IV_LENGTH = 16

function deriveKeyAndIv(passphrase: string, salt: Buffer): { key: Buffer; iv: Buffer } {
  let derived = Buffer.alloc(0)
  let block = Buffer.alloc(0)
  while (derived.length < KEY_LENGTH + IV_LENGTH) {
    block = createHash('md5').update(block).update(passphrase, 'utf8').update(salt).digest()
    derived = Buffer.concat([derived, block])
  }
  return {
    key: derived.subarray(0, KEY_LENGTH),
    iv: derived.subarray(KEY_LENGTH, KEY_LENGTH + IV_LENGTH),
  }
}

/** Throws if the ciphertext is not v1, or the passphrase does not open it. */
export function decryptTokenV1(ciphertext: string, passphrase: string): string {
  const data = Buffer.from(ciphertext, 'base64')
  if (data.length <= SALT_END || data.toString('latin1', 0, HEADER.length) !== HEADER) {
    throw new Error('Not a v1 ciphertext')
  }

  const { key, iv } = deriveKeyAndIv(passphrase, data.subarray(HEADER.length, SALT_END))
  const decipher = createDecipheriv('aes-256-cbc', key, iv)
  const plaintext = Buffer.concat([decipher.update(data.subarray(SALT_END)), decipher.final()])

  // Fatal decoding rejects the garbage a wrong passphrase can occasionally produce.
  return new TextDecoder('utf-8', { fatal: true }).decode(plaintext)
}
