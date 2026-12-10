/** Result shape and error mapping shared by the Customers server actions. No raw database error ever leaves the server. */

export type ActionCode = "invalid" | "phone_in_use" | "merge_order" | "conflict" | "forbidden" | "not_found" | "failed";
export type ActionResult<T extends object = object> = ({ ok: true } & T) | { ok: false; code: ActionCode };

export interface RpcError {
  code?: string | null;
  message?: string | null;
}

/** 23505 phone_in_use, 55000 merge_order, 55006 conflict (the row changed since the form loaded), P0002 not_found, 22023 invalid input, 42501 not allowed; anything else is a plain failure. */
export function codeFromRpcError(error: RpcError): ActionCode {
  if (error.code === "23505" && error.message?.includes("phone_in_use")) return "phone_in_use";
  if (error.code === "55000" && error.message?.includes("merge_order")) return "merge_order";
  if (error.code === "55006" && error.message?.includes("stale_version")) return "conflict";
  if (error.code === "P0002" && error.message?.includes("not_found")) return "not_found";
  if (error.code === "22023") return "invalid";
  if (error.code === "42501") return "forbidden";
  return "failed";
}

/**
 * Maps one RPC answer. A false or null answer means unknown id, another tenant's id or not allowed
 * (the database gives the same answer for all three), so it is reported as not_found.
 */
export function resultFromRpc<T extends object>(
  answer: { data: unknown; error: RpcError | null },
  onOk: (data: unknown) => T,
): ActionResult<T> {
  if (answer.error) return { ok: false, code: codeFromRpcError(answer.error) };
  if (answer.data === false || answer.data === null || answer.data === undefined) return { ok: false, code: "not_found" };
  return { ok: true, ...onOk(answer.data) };
}
