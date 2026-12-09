import { existsSync } from "node:fs";

// Integration tests use the local Supabase stack configured in the ignored .env.local.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
if (!process.env.NEXT_PUBLIC_SUPABASE_URL?.startsWith("http://127.0.0.1")) {
  throw new Error("Integration tests run only against the local Supabase stack (127.0.0.1).");
}
