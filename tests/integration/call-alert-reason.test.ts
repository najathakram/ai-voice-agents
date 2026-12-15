import { describe, expect, it } from "vitest";
import { callAlertReason } from "@/modules/notifications/present";
import { CALL_DISPOSITIONS, FOLLOW_UP_STATUSES } from "@/modules/calls/types";
import { ownerSql } from "../support/owner-sql";

/**
 * P59: the words on a call alert come from `callAlertReason`, which restates `private.call_needs_person` (the rule the
 * database trigger raised the alert by). Every status, disposition and follow-up value: both must agree on "is there a reason".
 * Reads only: no rows are written.
 */
const STATUSES = ["in_progress", "completed", "failed"] as const;

describe("callAlertReason against private.call_needs_person", () => {
  it("agrees for every combination", () => {
    const rows = ownerSql(
      `select s, d, f, private.call_needs_person(s, d, f) from unnest(array['${STATUSES.join("','")}']) s, unnest(array['${CALL_DISPOSITIONS.join("','")}']) d, unnest(array['${FOLLOW_UP_STATUSES.join("','")}']) f`,
    )
      .split("\n")
      .map((l) => l.split("|"));
    expect(rows).toHaveLength(STATUSES.length * CALL_DISPOSITIONS.length * FOLLOW_UP_STATUSES.length);
    for (const [status, disposition, followUpStatus, needs] of rows) {
      expect(callAlertReason({ status: status!, disposition: disposition!, followUpStatus: followUpStatus! } ) !== null, `${status} ${disposition} ${followUpStatus}`).toBe(needs === "t");
    }
  });
});
