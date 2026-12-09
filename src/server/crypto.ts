import "server-only";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/**
 * AES-256-GCM for calendar OAuth tokens, done in the application so the database only ever holds ciphertext.
 * The key is `TOKEN_ENCRYPTION_KEY` (32 random bytes, base64). Nothing here logs, and no error message carries
 * the key, the plaintext or the ciphertext.
 *
 * `aad` (additional authenticated data) binds a ciphertext to the row it belongs to, so a stolen blob cannot be
 * pasted onto another person's connection.
 */

export interface EncryptedBlob {
  /** base64 */
  ciphertext: string;
  /** base64, 12 bytes */
  iv: string;
  /** base64, 16 bytes */
  authTag: string;
}

export class TokenCryptoError extends Error {
  constructor(public readonly reason: "key_missing" | "key_invalid" | "decrypt_failed") {
    super(reason);
    this.name = "TokenCryptoError";
  }
}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Parses the configured key. base64 of exactly 32 bytes; anything else is refused. */
export function parseKey(raw: string | undefined): Buffer {
  if (!raw) throw new TokenCryptoError("key_missing");
  const key = Buffer.from(raw, "base64");
  if (key.length !== KEY_BYTES) throw new TokenCryptoError("key_invalid");
  return key;
}

export function encryptToken(plaintext: string, keyBase64: string | undefined, aad?: string): EncryptedBlob {
  const key = parseKey(keyBase64);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
  if (aad) cipher.setAAD(Buffer.from(aad, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: cipher.getAuthTag().toString("base64"),
  };
}

export function decryptToken(blob: EncryptedBlob, keyBase64: string | undefined, aad?: string): string {
  const key = parseKey(keyBase64);
  try {
    const iv = Buffer.from(blob.iv, "base64");
    const tag = Buffer.from(blob.authTag, "base64");
    if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES) throw new Error("shape");
    const decipher = createDecipheriv("aes-256-gcm", key, iv, { authTagLength: TAG_BYTES });
    if (aad) decipher.setAAD(Buffer.from(aad, "utf8"));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(blob.ciphertext, "base64")), decipher.final()]).toString("utf8");
  } catch {
    // Wrong key, wrong row, or tampered data all look the same on purpose.
    throw new TokenCryptoError("decrypt_failed");
  }
}
