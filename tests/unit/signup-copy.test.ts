import { describe, expect, it } from "vitest";
import { SIGNUP_CLOSED_TEXT, SIGNUP_MAIL_FAILED_TEXT, SIGNUP_PASSWORD_HINT, SIGNUP_PRICE_LINE, signUpErrorText } from "@/modules/tenancy/signup-copy";
import { parseSignupAnswer } from "@/modules/tenancy/model";

describe("sign-up words", () => {
  it("closed sign-up, a weak password and a mail failure each get their own plain line", () => {
    expect(signUpErrorText("signup_disabled")).toBe("Sign-up is not open yet.");
    expect(signUpErrorText("weak_password")).toBe(SIGNUP_PASSWORD_HINT);
    expect(signUpErrorText("over_email_send_rate_limit")).toBe("We couldn't send the email. Try again in a few minutes.");
    expect(signUpErrorText(undefined)).toBe(SIGNUP_MAIL_FAILED_TEXT);
  });
  it("no error line says whether an address already has an account, and no copy has an en or em dash", () => {
    for (const code of ["user_already_exists", "email_exists", "identity_already_exists"]) expect(signUpErrorText(code)).toBe(SIGNUP_MAIL_FAILED_TEXT);
    for (const t of [SIGNUP_CLOSED_TEXT, SIGNUP_MAIL_FAILED_TEXT, SIGNUP_PASSWORD_HINT, SIGNUP_PRICE_LINE]) expect(t).not.toMatch(/[–—]/);
  });
  it("the answer of signup_create_business: a business, an invitation first, or nothing", () => {
    const id = "11111111-1111-4111-8111-111111111111";
    expect(parseSignupAnswer({ ok: true, tenant_id: id, created: false })).toEqual({ kind: "ok", tenantId: id });
    expect(parseSignupAnswer({ error: "invited" })).toEqual({ kind: "invited" });
    for (const x of [{ error: "not_found" }, { ok: true, tenant_id: "x" }, { ok: false, tenant_id: id }, null, "s", 3]) expect(parseSignupAnswer(x)).toEqual({ kind: "refused" });
  });
});
