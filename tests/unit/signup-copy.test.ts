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
