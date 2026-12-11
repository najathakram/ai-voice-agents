import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/** Walks src/ so a new caller of Twilio shows up here, not in production. */
function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sourceFiles(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

const root = join(process.cwd(), "src");
const files = sourceFiles(root).map((p) => ({ path: relative(process.cwd(), p).split(sep).join("/"), text: readFileSync(p, "utf8") }));

describe("the only way to Twilio", () => {
  it("messages.create only in src/integrations/twilio/sms.ts, called only from src/modules/texts/send.ts", () => {
    const creators = files.filter((f) => /\bmessages\s*\.\s*create\s*\(/.test(f.text)).map((f) => f.path);
    expect(creators).toEqual(["src/integrations/twilio/sms.ts"]);

    const importers = files.filter((f) => /integrations\/twilio\/sms["']/.test(f.text) && !f.path.endsWith("src/integrations/twilio/sms.ts")).map((f) => f.path);
    expect(importers).toEqual(["src/modules/texts/send.ts"]);

    const sdk = files.filter((f) => /(?:from|import\(|require\()\s*["']twilio(?:\/[^"']*)?["']/.test(f.text) && !f.path.startsWith("src/integrations/twilio/verify.ts")).map((f) => f.path);
    expect(sdk).toEqual(["src/integrations/twilio/sms.ts"]);
  });

  it("only send.ts calls sendText; the notification worker reaches it through sendOwnerDelivery", () => {
    const callers = files.filter((f) => /\bsendText\s*\(/.test(f.text) && !f.path.endsWith("src/modules/texts/send.ts")).map((f) => f.path);
    expect(callers).toEqual([]);
    const owners = files.filter((f) => /\bsendOwnerDelivery\s*\(/.test(f.text)).map((f) => f.path).sort();
    expect(owners).toEqual(["src/modules/notifications/deliver.ts", "src/modules/texts/send.ts"]);
  });
});
