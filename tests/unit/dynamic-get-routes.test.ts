import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * L-065: with cacheComponents, Next decides at build time whether a GET route is static by running it, and marks it
 * dynamic by throwing from the first dynamic call (cookies(), headers(), connection()). A GET handler whose catch
 * answers every error swallows that signal, and the build saves the catch's answer as a static file (the B8 Google
 * callback did this and answered 500 at runtime). So such a handler must await connection() before its first try.
 */
function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return routeFiles(p);
    return name === "route.ts" ? [p] : [];
  });
}

const GET_EXPORT = /export (async )?function GET|export const GET/;

/** The GET handler's source onward: the export line to the end of the file (helpers above it are not the handler). */
export const getRoutes = routeFiles(join(process.cwd(), "src", "app"))
  .map((file) => ({ file: file.replace(/\\/g, "/"), src: readFileSync(file, "utf8") }))
  .filter(({ src }) => GET_EXPORT.test(src))
  .map(({ file, src }) => ({ file, body: src.slice(src.search(GET_EXPORT)) }));

/**
 * True when the handler has a catch that answers every error (`catch {`) and nothing dynamic runs before the try that
 * owns it: no `await connection()` and no read of the request. Code inside that try does not count, because the
 * catch would swallow the signal.
 */
export function swallowsDynamicSignal(body: string): boolean {
  const bareCatch = body.search(/catch\s*\{/);
  if (bareCatch === -1) return false;
  const before = body.slice(0, body.lastIndexOf("try", bareCatch));
  return !before.includes("await connection()") && !/\brequest\./.test(before);
}

describe("GET routes stay dynamic (L-065)", () => {
  it("finds the GET routes, the Google callback among them", () => {
    expect(getRoutes.some(({ file }) => file.endsWith("api/integrations/google/callback/route.ts"))).toBe(true);
  });

  it("a GET handler with a catch that answers everything is dynamic before that try (connection() or a request read)", () => {
    expect(getRoutes.filter(({ body }) => swallowsDynamicSignal(body)).map(({ file }) => file)).toEqual([]);
  });

  it("the rule catches the B8 shape and accepts the fix", () => {
    expect(swallowsDynamicSignal("export async function GET() {\n  try {\n    await work();\n  } catch {\n    return done();\n  }\n}")).toBe(true);
    expect(swallowsDynamicSignal("export async function GET() {\n  try {\n    await connection();\n  } catch {\n    return done();\n  }\n}")).toBe(true);
    expect(swallowsDynamicSignal("export async function GET() {\n  await connection();\n  try {\n    await work();\n  } catch {\n    return done();\n  }\n}")).toBe(false);
    expect(swallowsDynamicSignal("export async function GET() {\n  try {\n    await work();\n  } catch (e) {\n    throw e;\n  }\n}")).toBe(false);
    expect(swallowsDynamicSignal("export async function GET(request) {\n  const q = request.nextUrl.searchParams;\n  try {\n    await work(q);\n  } catch {\n    return done();\n  }\n}")).toBe(false);
    expect(swallowsDynamicSignal("export async function GET(request) {\n  try {\n    const q = request.nextUrl.searchParams;\n  } catch {\n    return done();\n  }\n}")).toBe(true);
  });
});
