import { readFileSync } from "node:fs";
import path from "node:path";

/**
 * Official provider fixtures (tests/fixtures/contracts/<provider>/<name>.json). Each file is `{ _source, payload }`:
 * `_source` names the official URLs, the version and what was changed from the published example. A fixture without
 * a URL and a version is refused, so none can be added without saying where it came from.
 */
export function contractFixture<T = unknown>(provider: string, name: string): T {
  const file = JSON.parse(readFileSync(path.join(process.cwd(), "tests/fixtures/contracts", provider, `${name}.json`), "utf8")) as {
    _source?: { urls?: string[]; version?: string };
    payload: T;
  };
  if (!file._source?.urls?.length || !file._source.version) throw new Error(`fixture ${provider}/${name} has no _source url and version`);
  return structuredClone(file.payload);
}
