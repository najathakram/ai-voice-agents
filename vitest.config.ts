import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import tsconfigPaths from "vite-tsconfig-paths";

export default defineConfig({
  plugins: [tsconfigPaths()],
  resolve: {
    // `server-only` throws outside the react-server condition; tests run server code directly.
    alias: { "server-only": fileURLToPath(new URL("./tests/support/server-only-stub.ts", import.meta.url)) },
  },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.ts", "src/**/*.test.ts"],
          environment: "node",
          env: { PHONIC_BASE_URL: "http://127.0.0.1:9/v1" },
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: ["tests/integration/**/*.test.ts"],
          setupFiles: ["tests/support/load-env.ts"],
          environment: "node",
          // Anything that slips past a fake goes to a port that answers nothing, never to api.phonic.ai.
          env: { PHONIC_BASE_URL: "http://127.0.0.1:9/v1" },
          // Integration tests share one local Supabase database: run serially.
          fileParallelism: false,
          testTimeout: 30_000,
        },
      },
    ],
  },
});
