import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

/**
 * Runs one SQL statement as the database owner inside the local Supabase container (the stack in SUPABASE_DB_URL).
 * Only for test set-up that no client role may do on purpose: the appointment status guard refuses every direct
 * UPDATE from the API roles, so a test that must move a timestamp (a wait that is "over", a connection that has been
 * unreachable for half an hour) does it here. Refuses any non-loopback database.
 */
const containers = new Map<string, string>();

function containerFor(): string {
  const url = new URL(process.env.SUPABASE_DB_URL ?? "postgresql://invalid");
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) throw new Error("ownerSql only runs against the local stack");
  // Looked up once per port: every lookup is a second docker call.
  const known = containers.get(url.port);
  if (known) return known;
  const container = execFileSync("docker", ["ps", "--filter", `publish=${url.port}`, "--format", "{{.Names}}"], { encoding: "utf8" }).trim().split(/\s+/)[0];
  if (!container) throw new Error("local database container not found");
  containers.set(url.port, container);
  return container;
}

export function ownerSql(sql: string): string {
  return execFileSync("docker", ["exec", containerFor(), "psql", "-U", "postgres", "-v", "ON_ERROR_STOP=1", "-t", "-A", "-c", sql], { encoding: "utf8" }).trim();
}

let session: { child: ChildProcessWithoutNullStreams; text: () => string; drop: (upTo: number) => void } | null = null;
let counter = 0;

/**
 * The same as `ownerSql` for tests that move time many times: one psql process is kept open (a docker exec per
 * statement costs about a second and a half). The statement runs inside one transaction. Call `closeOwnerSql` at the end.
 */
export async function ownerSqlFast(sql: string): Promise<void> {
  if (!session) {
    const child = spawn("docker", ["exec", "-i", containerFor(), "psql", "-U", "postgres", "-q", "-t", "-A"], { stdio: ["pipe", "pipe", "pipe"] });
    let buffer = "";
    child.stdout.on("data", (d: Buffer) => void (buffer += d.toString()));
    child.stderr.on("data", (d: Buffer) => void (buffer += `ERR ${d.toString()}`));
    session = { child, text: () => buffer, drop: (n) => void (buffer = buffer.slice(n)) };
  }
  counter += 1;
  const mark = `done-${counter}`;
  const current = session;
  current.child.stdin.write(`begin;\n${sql}\ncommit;\nselect '${mark}';\n`);
  for (let waited = 0; waited < 30_000; waited += 5) {
    const text = current.text();
    const at = text.indexOf(mark);
    if (at >= 0) {
      const before = text.slice(0, at);
      current.drop(at + mark.length);
      if (before.includes("ERR ")) throw new Error(`owner sql failed: ${before.slice(0, 300)}`);
      return;
    }
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error("owner sql did not answer");
}

export function closeOwnerSql(): void {
  session?.child.kill();
  session = null;
}
