// Manual pilot: node stryker run via `pnpm mutate:scheduling`. Pure-logic scheduling files only (DB-bound ones need a stack).
const config = {
  mutate: [
    "src/modules/scheduling/slots.ts",
    "src/modules/scheduling/hours.ts",
    "src/modules/scheduling/status.ts",
    "src/modules/scheduling/google-words.ts",
    "src/modules/scheduling/result.ts",
  ],
  testRunner: "vitest",
  plugins: ["@stryker-mutator/vitest-runner"],
  vitest: { configFile: "vitest.stryker.config.ts" },
  coverageAnalysis: "perTest",
  reporters: ["clear-text", "json"],
  jsonReporter: { fileName: "reports/mutation/mutation.json" },
  ignorePatterns: [".claude", "reports", ".next"],
};

export default config;
