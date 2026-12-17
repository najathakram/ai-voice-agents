import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isExistingAccount, SIGNUP_CLOSED_TEXT, SIGNUP_MAIL_FAILED_TEXT, SIGNUP_PASSWORD_HINT, SIGNUP_PRICE_LINE, signUpErrorText } from "@/modules/tenancy/signup-copy";
import { parseSignupAnswer } from "@/modules/tenancy/model";

describe("sign-up words", () => {
  it("closed sign-up, a weak password and a mail failure each get their own plain line", () => {
    expect(signUpErrorText("signup_disabled")).toBe("Sign-up is not open yet.");
    expect(signUpErrorText("weak_password")).toBe(SIGNUP_PASSWORD_HINT);
    expect(signUpErrorText("over_email_send_rate_limit")).toBe("We couldn't send the email. Try again in a few minutes.");
    expect(signUpErrorText(undefined)).toBe(SIGNUP_MAIL_FAILED_TEXT);
  });
  it("an address that already has an account is not an error (the same check-email screen shows), and no copy has an en or em dash", () => {
    for (const code of ["user_already_exists", "email_exists", "identity_already_exists"]) expect(isExistingAccount(code)).toBe(true);
    for (const code of ["signup_disabled", "weak_password", undefined]) expect(isExistingAccount(code)).toBe(false);
    for (const t of [SIGNUP_CLOSED_TEXT, SIGNUP_MAIL_FAILED_TEXT, SIGNUP_PASSWORD_HINT, SIGNUP_PRICE_LINE]) expect(t).not.toMatch(/[–—]/);
  });
  it("the answer of signup_create_business: a business, an invitation first, or nothing", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(parseSignupAnswer({ ok: true, tenant_id: id, created: false })).toEqual({ kind: "ok", tenantId: id });
    expect(parseSignupAnswer({ error: "invited" })).toEqual({ kind: "invited" });
    for (const x of [{ error: "not_found" }, { ok: true, tenant_id: "x" }, { ok: false, tenant_id: id }, null, "s", 3]) expect(parseSignupAnswer(x)).toEqual({ kind: "refused" });
  });
});

describe("sign-up price line", () => {
  // Reads the seed row of the one plan, so the words fail the test the day a price or the allowance changes.
  const seed = readFileSync("supabase/migrations/20261212050000_billing.sql", "utf8");
  const m = /'standard', 'usd', null, null, null, (\d+), (\d+),\s*(\d+),/.exec(seed);
  it("quotes the setup price, the monthly price and the minutes of the plan seed", () => {
    expect(m).not.toBeNull();
    const [monthly, setup, minutes] = m!.slice(1).map(Number) as [number, number, number];
    const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US")}`;
    expect(SIGNUP_PRICE_LINE).toContain(`${usd(setup)} one-time setup`);
    expect(SIGNUP_PRICE_LINE).toContain(`${usd(monthly)} a month`);
    expect(SIGNUP_PRICE_LINE).toContain(`${minutes.toLocaleString("en-US")} minutes`);
  });
});
