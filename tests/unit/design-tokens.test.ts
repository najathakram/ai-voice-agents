import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

describe("design tokens", () => {
  it("cn keeps a type size and a text colour", () => {
    expect(cn("text-headline", "text-muted-foreground")).toBe("text-headline text-muted-foreground");
  });
  it("cn lets the design type size replace a default one", () => {
    expect(cn("text-sm", "text-headline")).toBe("text-headline");
  });
  it("cn lets the card shadow replace a default one", () => {
    expect(cn("shadow-sm", "shadow-card")).toBe("shadow-card");
  });
  it("buttons: tinted variant, rounded-lg and press scale", () => {
    const tinted = buttonVariants({ variant: "tinted" });
    expect(tinted).toContain("bg-accent");
    expect(tinted).toContain("text-accent-foreground");
    const base = buttonVariants();
    expect(base).toContain("rounded-lg");
    expect(base).toContain("active:scale-[0.97]");
  });
  it("globals.css carries the palette, type, shadow and bar tokens", () => {
    const css = readFileSync(join(process.cwd(), "src/app/globals.css"), "utf8");
    for (const s of ["--background: #f7faff", "--text-display: 1.75rem", "--shadow-card:", ".material-bar"]) {
      expect(css).toContain(s);
    }
  });
});
