import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** Shipped S7 copy: plain words, no en or em dashes (owner rule). Scans the files that carry S7 wording. */
const FILES = [
  "src/modules/ops/thresholds.ts",
  "src/modules/ops/metrics.ts",
  "src/components/ops/delayed-note.tsx",
  "src/components/ops/metrics-panel.tsx",
  "src/components/calls/status-badges.tsx",
  "src/components/refresh/screen-refresh.tsx",
  "src/modules/calls/recording.ts",
];

describe("S7 copy has no en or em dashes", () => {
  it.each(FILES)("%s", (file) => {
    const text = readFileSync(file, "utf8");
    expect(text.match(/[–—]/g)).toBeNull();
  });
});
