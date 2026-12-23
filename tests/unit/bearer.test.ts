import { describe, expect, it } from "vitest";
import { hasBearer } from "@/server/bearer";

const headers = (authorization?: string) => new Headers(authorization === undefined ? {} : { authorization });

describe("hasBearer", () => {
  it.each([undefined, ""])("a secret that is not set (%j) refuses every request", (secret) => {
    for (const value of ["Bearer ", "Bearer undefined", "Bearer x", undefined]) {
      expect(hasBearer(headers(value), secret), String(value)).toBe(false);
    }
  });

  it("a set secret lets only the exact value through", () => {
    const secret = "job-secret-synthetic";
    expect(hasBearer(headers(`Bearer ${secret}`), secret)).toBe(true);
    for (const value of [`Bearer ${secret}x`, `Bearer ${secret.slice(1)}`, `Bearer ${secret.toUpperCase()}`, secret, "Bearer ", undefined]) {
      expect(hasBearer(headers(value), secret), String(value)).toBe(false);
    }
  });
});
