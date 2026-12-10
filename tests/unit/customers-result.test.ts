import { describe, expect, it } from "vitest";
import { codeFromRpcError, resultFromRpc } from "@/modules/customers/result";

describe("customers action results", () => {
  it("tells the three database errors apart and hides everything else", () => {
    expect(codeFromRpcError({ code: "23505", message: "phone_in_use" })).toBe("phone_in_use");
    expect(codeFromRpcError({ code: "23505", message: "duplicate key value violates unique constraint" })).toBe("failed");
    expect(codeFromRpcError({ code: "22023", message: "invalid stage" })).toBe("invalid");
    expect(codeFromRpcError({ code: "42501", message: "not authenticated" })).toBe("forbidden");
    expect(codeFromRpcError({ code: "XX000", message: "relation public.leads secret detail" })).toBe("failed");
  });
  it("tells a merge that was merged again from other failures, and a refused undo from a plain failure", () => {
    expect(codeFromRpcError({ code: "55000", message: "merge_order" })).toBe("merge_order");
    expect(codeFromRpcError({ code: "55000", message: "merge chain too long" })).toBe("failed");
    expect(codeFromRpcError({ code: "P0002", message: "not_found" })).toBe("not_found");
    expect(codeFromRpcError({ code: "P0002", message: "something else" })).toBe("failed");
  });
  it("maps false and null answers to not_found and passes real answers through", () => {
    expect(resultFromRpc({ data: false, error: null }, () => ({}))).toEqual({ ok: false, code: "not_found" });
    expect(resultFromRpc({ data: null, error: null }, () => ({}))).toEqual({ ok: false, code: "not_found" });
    expect(resultFromRpc({ data: true, error: null }, () => ({}))).toEqual({ ok: true });
    expect(resultFromRpc({ data: "abc", error: null }, (d) => ({ id: String(d) }))).toEqual({ ok: true, id: "abc" });
    expect(resultFromRpc({ data: null, error: { code: "22023" } }, () => ({}))).toEqual({ ok: false, code: "invalid" });
  });
  it("C3: a phone_in_use refusal carries the id of the live customer holding the number, and nothing else from the error", () => {
    const kept = "799552d1-d77e-4ef3-9bb5-908bdf2f5877";
    expect(resultFromRpc({ data: null, error: { code: "23505", message: "phone_in_use", details: kept } }, () => ({}))).toEqual({ ok: false, code: "phone_in_use", keptId: kept });
    expect(resultFromRpc({ data: null, error: { code: "23505", message: "phone_in_use", details: "not an id" } }, () => ({}))).toEqual({ ok: false, code: "phone_in_use" });
  });
  it("never carries the raw error message", () => {
    const r = resultFromRpc({ data: null, error: { code: "XX000", message: "secret" } }, () => ({}));
    expect(JSON.stringify(r)).not.toContain("secret");
  });
});

describe("a save made against an older version", () => {
  it("is a conflict, not a plain failure, and only for the stale_version answer", () => {
    expect(codeFromRpcError({ code: "55006", message: "stale_version" })).toBe("conflict");
    expect(codeFromRpcError({ code: "55006", message: "something else" })).toBe("failed");
  });
});
