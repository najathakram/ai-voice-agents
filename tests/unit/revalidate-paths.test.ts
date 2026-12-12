import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * P33: every `revalidatePath(...)` under src/ names a route that has a page. A path that matches no page refreshes
 * nothing and nobody notices (the scheduling actions refreshed `/calendar`, which does not exist; the screen is
 * `/appointments`). Route groups `(x)` add no segment; `[id]` matches one dynamic part; a `${...}` part of a template
 * literal stands for a dynamic part.
 */
const SRC = join(process.cwd(), "src");
const APP = join(SRC, "app");

function walk(dir: string, into: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, into);
    else into.push(p);
  }
  return into;
}

/** The routes that have a page, as arrays of segments; a dynamic segment is the string "[]". */
function pageRoutes(): string[][] {
  return walk(APP)
    .filter((f) => /[\\/]page\.tsx$/.test(f))
    .map((f) =>
      relative(APP, f)
        .split(sep)
        .slice(0, -1)
        .filter((s) => !/^\(.*\)$/.test(s))
        .map((s) => (/^\[.*\]$/.test(s) ? "[]" : s)),
    );
}

const DYNAMIC = "\u0000";

/** Matches the literal or template path against the routes. A `${...}` part only matches a dynamic segment. */
function hasPage(path: string, routes: string[][]): boolean {
  const parts = path.split("/").filter(Boolean);
  return routes.some((route) => route.length === parts.length && route.every((seg, i) => (seg === "[]" ? parts[i]!.length > 0 : !parts[i]!.includes(DYNAMIC) && seg === parts[i])));
}

interface Call {
  file: string;
  path: string;
}

/** Every first argument of `revalidatePath(` that is a string or a template literal. A computed argument fails the test. */
function calls(): { found: Call[]; unreadable: string[] } {
  const found: Call[] = [];
  const unreadable: string[] = [];
  for (const file of walk(SRC).filter((f) => /\.(ts|tsx)$/.test(f))) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/\brevalidatePath\(\s*([^,)]*)/g)) {
      const arg = m[1]!.trim();
      const rel = relative(process.cwd(), file).split(sep).join("/");
      const literal = /^(["'])(.*)\1$/.exec(arg) ?? /^`(.*)`$/.exec(arg);
      if (!literal) {
        // The import line `import { revalidatePath } from` never reaches here (no open parenthesis); anything else is computed.
        unreadable.push(`${rel}: ${arg}`);
        continue;
      }
      const raw = literal[literal.length - 1]!;
      found.push({ file: rel, path: raw.replace(/\$\{[^}]*\}/g, DYNAMIC) });
    }
  }
  return { found, unreadable };
}

describe("revalidatePath names real pages (P33)", () => {
  const routes = pageRoutes();
  const { found, unreadable } = calls();

  it("sees the app's pages and a healthy number of calls (not a vacuous pass)", () => {
    expect(routes.length).toBeGreaterThan(10);
    expect(found.length).toBeGreaterThan(10);
  });

  it("matches static, dynamic and template paths the way Next does", () => {
    const sample = [["appointments"], ["calls", "[]"], ["settings", "scheduling"], []];
    expect(hasPage("/appointments", sample)).toBe(true);
    expect(hasPage(`/calls/${DYNAMIC}`, sample)).toBe(true);
    expect(hasPage("/calls/123", sample)).toBe(true);
    expect(hasPage(`/appointments/${DYNAMIC}`, sample)).toBe(false);
    expect(hasPage("/calendar", sample)).toBe(false);
    expect(hasPage("/", sample)).toBe(true);
    expect(hasPage("/settings", sample)).toBe(false);
  });

  it("every call names a path with a page", () => {
    const missing = found.filter((c) => !hasPage(c.path, routes)).map((c) => `${c.file}: ${c.path.replace(DYNAMIC, "${...}")}`);
    expect(missing).toEqual([]);
  });

  it("no call computes its path (a computed path cannot be checked here)", () => {
    expect(unreadable).toEqual([]);
  });
});
