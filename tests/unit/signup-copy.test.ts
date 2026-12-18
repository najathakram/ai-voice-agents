import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  authAnswer,
  authAnswerText,
  emailProblem,
  loginErrorText,
  SIGNUP_CLOSED_TEXT,
  SIGNUP_HELP_LINE,
  SIGNUP_PASSWORD_HINT,
  SIGNUP_PRICE_LINE,
  type AuthAnswer,
} from "@/modules/tenancy/signup-copy";
import { parseSignupAnswer } from "@/modules/tenancy/model";

const err = (code: string | undefined, status: number) => ({ code, status });

describe("what every auth form tells the person (the same for any address)", () => {
  it("address-dependent refusals read as sent", () => {
    expect(authAnswer(null)).toBe("sent");
    expect(authAnswer(undefined)).toBe("sent");
    for (const e of [
      err("over_email_send_rate_limit", 429),
      err("unexpected_failure", 500),
      err(undefined, 500),
      err(undefined, 502),
      err("user_already_exists", 422),
      err("email_exists", 422),
      err("identity_already_exists", 422),
      err("some_code_added_later", 400),
    ])
      expect(authAnswer(e), JSON.stringify(e)).toBe("sent");
  });
  it("each other known code gets its own answer", () => {
    const rows: [ReturnType<typeof err>, AuthAnswer][] = [
      [err("validation_failed", 400), "bad_email"],
      [err("email_address_invalid", 400), "bad_email"],
      [err("weak_password", 422), "weak_password"],
      [err("signup_disabled", 422), "closed"],
    ];
    for (const [e, answer] of rows) expect(authAnswer(e), JSON.stringify(e)).toBe(answer);
  });
  it("captcha_failed and over_request_rate_limit get their own lines", () => {
    expect(authAnswer(err("captcha_failed", 400))).toBe("captcha");
    expect(authAnswer(err("over_request_rate_limit", 429))).toBe("too_many_from_network");
    expect(authAnswerText("captcha")).toBe("We couldn't check this browser. Wait a moment and try again.");
    expect(authAnswerText("too_many_from_network")).toBe("Too many tries from this network. Wait five minutes and try again.");
  });
  it("no HTTP answer reads as offline", () => {
    expect(authAnswer(err(undefined, 0))).toBe("offline");
    expect(authAnswer(new TypeError("Failed to fetch"))).toBe("offline");
    expect(authAnswerText("offline")).toBe("Check your connection and try again.");
  });
  it("empty or whitespace email makes no Auth call", () => {
    for (const e of ["", " ", "\t\n "]) expect(emailProblem(e)).toBe("bad_email");
    expect(emailProblem(" a@b.test ")).toBeNull();
    expect(authAnswerText("bad_email")).toBe("Check the email address.");
    expect(authAnswerText("weak_password")).toBe(SIGNUP_PASSWORD_HINT);
    expect(authAnswerText("closed")).toBe(SIGNUP_CLOSED_TEXT);
  });
  it("sign-in shows only address-independent lines: a wrong login, a network limit, captcha, offline, or the generic line", () => {
    expect(loginErrorText(err("invalid_credentials", 400))).toBe("Email or password is incorrect.");
    expect(loginErrorText(err("over_request_rate_limit", 429))).toBe(authAnswerText("too_many_from_network"));
    expect(loginErrorText(err("captcha_failed", 400))).toBe(authAnswerText("captcha"));
    expect(loginErrorText(err(undefined, 0))).toBe(authAnswerText("offline"));
    for (const e of [err("over_email_send_rate_limit", 429), err("unexpected_failure", 500), err("user_already_exists", 422), err(undefined, 500)])
      expect(loginErrorText(e), JSON.stringify(e)).toBe("Sign in failed. Try again.");
  });
  it("the owner-approved lines, word for word, with no en or em dash", () => {
    expect(SIGNUP_CLOSED_TEXT).toBe("Sign-up opens soon. We are not taking new accounts online yet. Email hello@oiee.io and we will set you up.");
    expect(SIGNUP_HELP_LINE).toBe(
      "No email after a few minutes? Check your spam folder, then tap Send again. Still nothing? Write to hello@oiee.io and we will help.",
    );
    for (const a of ["bad_email", "weak_password", "captcha", "too_many_from_network", "closed", "offline"] as const) expect(authAnswerText(a)).not.toMatch(/[–—]/);
    for (const t of [SIGNUP_CLOSED_TEXT, SIGNUP_HELP_LINE, SIGNUP_PASSWORD_HINT, SIGNUP_PRICE_LINE]) expect(t).not.toMatch(/[–—]/);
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
