import { execFileSync } from "node:child_process";

/**
 * Runs one SQL statement as the database owner inside the local Supabase container (the stack in SUPABASE_DB_URL).
 * Only for test set-up that no client role may do on purpose: the appointment status guard refuses every direct
 * UPDATE from the API roles, so a test that must move a timestamp (a wait that is "over", a connection that has been
 * unreachable for half an hour) does it here. Refuses any non-loopback database.
 */
export function ownerSql(sql: string): string {
  const url = new URL(process.env.SUPABASE_DB_URL ?? "postgresql://invalid");
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw new Error("ownerSql only runs against the local stack");
  const container = execFileSync("docker", ["ps", "--filter", `publish=${url.port}`, "--format", "{{.Names}}"], { encoding: "utf8" }).trim().split(/\s+/)[0];
  if (!container) throw new Error("local database container not found");
  return execFileSync("docker", ["exec", container, "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql], { encoding: "utf8" }).trim();
}
