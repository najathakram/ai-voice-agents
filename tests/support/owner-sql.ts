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

export interface OwnerSession {
  /** Sends statements as they are (no begin/commit added) and waits for the answer. Returns the text and whether an error showed. */
  send(sql: string, timeoutMs?: number): Promise<{ text: string; error: string | null; ms: number }>;
  /** Sends statements and does not wait (a statement that is expected to block on a lock). */
  fire(sql: string): void;
  /** Waits until the output has the marker (used after `fire`). */
  waitFor(marker: string, timeoutMs: number): Promise<boolean>;
  close(): void;
}

/**
 * A psql process of its own, kept open across calls, so a test can HOLD a transaction (a lock) while other clients run.
 * Unlike `ownerSqlFast` it adds no begin/commit: the test says when the transaction starts and ends. Errors are shown
 * with their SQLSTATE (verbose output), so a test can tell 23P01 from 40P01. Never shares state with `ownerSqlFast`.
 */
export function openOwnerSession(): OwnerSession {
  const child = spawn("docker", ["exec", "-i", containerFor(), "psql", "-U", "postgres", "-q", "-t", "-A", "-v", "VERBOSITY=verbose"], { stdio: ["pipe", "pipe", "pipe"] });
  let buffer = "";
  child.stdout.on("data", (d: Buffer) => void (buffer += d.toString()));
  child.stderr.on("data", (d: Buffer) => void (buffer += `ERR ${d.toString()}`));
  let n = 0;
  const waitFor = async (marker: string, timeoutMs: number): Promise<boolean> => {
    for (let waited = 0; waited < timeoutMs; waited += 5) {
      if (buffer.includes(marker)) return true;
      await new Promise((r) => setTimeout(r, 5));
    }
    return false;
  };
  return {
    async send(sql, timeoutMs = 30_000) {
      n += 1;
      const mark = `sess-${n}-${Math.random().toString(36).slice(2, 8)}`;
      const started = Date.now();
      // \echo works inside an aborted transaction (a select would not), so the marker always shows. The marker goes out on
      // BOTH pipes (\echo on stdout, \warn on stderr): the two pipes are not ordered against each other, so an error of
      // this statement can arrive after the stdout marker. Within one pipe the order is kept, so once both markers have
      // arrived every earlier error and result has too. \warn -n: psql otherwise writes text and newline separately, and a lone
      // newline chunk would be read as an ERR by the next send.
      child.stdin.write(`${sql}\n\\echo ${mark}\n\\warn -n ${mark}\n`);
      const both = async (): Promise<boolean> => {
        for (let waited = 0; waited < timeoutMs; waited += 5) {
          if (buffer.split(mark).length - 1 >= 2) return true;
          await new Promise((r) => setTimeout(r, 5));
        }
        return false;
      };
      const ok = await both();
      const end = buffer.lastIndexOf(mark) + mark.length;
      const text = ok ? buffer.slice(0, end).replace(`ERR ${mark}`, "").replace(mark, "") : buffer;
      if (ok) buffer = buffer.slice(end);
      const err = /ERR [\s\S]*/.exec(text);
      return { text, error: ok ? (err ? err[0] : null) : "timeout", ms: Date.now() - started };
    },
    fire(sql) {
      child.stdin.write(`${sql}\n`);
    },
    waitFor,
    close() {
      try {
        child.stdin.write("rollback;\n\\q\n");
      } catch {
        /* the process may be gone */
      }
      child.kill();
    },
  };
}
