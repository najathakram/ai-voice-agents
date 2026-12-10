import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptToken, encryptToken, parseKey, TokenCryptoError } from "@/server/crypto";

const key = () => randomBytes(32).toString("base64");

describe("token encryption (AES-256-GCM)", () => {
  it("round-trips, and the stored form never contains the plaintext", () => {
    const k = key();
    const blob = encryptToken('{"refreshToken":"1//SYNTHETIC-refresh-token"}', k, "tenant:connection");
    expect(JSON.stringify(blob)).not.toContain("SYNTHETIC");
    expect(decryptToken(blob, k, "tenant:connection")).toBe('{"refreshToken":"1//SYNTHETIC-refresh-token"}');
  });

  it("uses a fresh iv every time", () => {
    const k = key();
    const a = encryptToken("same", k);
    const b = encryptToken("same", k);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });

  it("refuses the wrong key, a tampered ciphertext, a tampered tag and a different row (aad)", () => {
    const k = key();
    const blob = encryptToken("secret", k, "t:s");
    expect(() => decryptToken(blob, key(), "t:s")).toThrow(TokenCryptoError);
    const flipped = Buffer.from(blob.ciphertext, "base64");
    flipped[0] = flipped[0]! ^ 1;
    expect(() => decryptToken({ ...blob, ciphertext: flipped.toString("base64") }, k, "t:s")).toThrow(TokenCryptoError);
    const tag = Buffer.from(blob.authTag, "base64");
    tag[0] = tag[0]! ^ 1;
    expect(() => decryptToken({ ...blob, authTag: tag.toString("base64") }, k, "t:s")).toThrow(TokenCryptoError);
    expect(() => decryptToken(blob, k, "other:row")).toThrow(TokenCryptoError);
  });

  it("errors never carry the key, plaintext or ciphertext", () => {
    const k = key();
    const blob = encryptToken("hunter2-plaintext", k);
    for (const attempt of [() => decryptToken(blob, key()), () => decryptToken({ ...blob, iv: "AAAA" }, k), () => parseKey("not-32-bytes")]) {
      try {
        attempt();
        throw new Error("should have thrown");
      } catch (e) {
        const text = `${(e as Error).message} ${(e as Error).stack ?? ""}`;
        expect(text).not.toContain(k);
        expect(text).not.toContain("hunter2");
        expect(text).not.toContain(blob.ciphertext);
      }
    }
  });

  it("refuses a missing or wrong-sized key", () => {
    expect(() => parseKey(undefined)).toThrow(/key_missing/);
    expect(() => parseKey(Buffer.alloc(16).toString("base64"))).toThrow(/key_invalid/);
    expect(() => encryptToken("x", undefined)).toThrow(TokenCryptoError);
  });
});
