import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import manifest from "@/app/manifest";

describe("web app manifest", () => {
  const m = manifest();
  it("names the app and keeps it inside one scope", () => {
    expect(m.id).toBe("/");
    expect(m.name).toBe("oiee");
    expect(m.short_name).toBe("oiee");
    expect(m.description).toBe("On it, every inquiry.");
    expect(m.start_url).toBe("/");
    expect(m.scope).toBe("/");
    expect(m.display).toBe("standalone");
    expect(m.background_color).toBe("#f7f8fa");
    expect(m.theme_color).toBe("#f7f8fa");
  });
  it("lists 192, 512 and one maskable icon", () => {
    const icons = m.icons ?? [];
    expect(icons.some((i) => i.sizes === "192x192" && i.purpose !== "maskable")).toBe(true);
    expect(icons.some((i) => i.sizes === "512x512" && i.purpose !== "maskable")).toBe(true);
    expect(icons.filter((i) => i.purpose === "maskable")).toHaveLength(1);
  });
  it("points every icon at a file under public/", () => {
    for (const i of m.icons ?? []) expect(existsSync(join(process.cwd(), "public", i.src)), i.src).toBe(true);
  });
});
