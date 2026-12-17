import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ContinueSetup } from "@/components/today/continue-setup";

const render = (role: "owner" | "manager" | "staff", status: "onboarding" | "active" | "suspended") =>
  renderToStaticMarkup(createElement(ContinueSetup, { role, status }));

describe("Today: Continue setting up oiee", () => {
  it("an owner of an onboarding business sees the line, linking to /setup", () => {
    const html = render("owner", "onboarding");
    expect(html).toContain("Continue setting up oiee");
    expect(html).toContain('href="/setup"');
  });
  it("an active business shows no line", () => {
    expect(render("owner", "active")).toBe("");
  });
  it("a manager or staff member of an onboarding business shows no line (setup and payment are the owner's)", () => {
    expect(render("manager", "onboarding")).toBe("");
    expect(render("staff", "onboarding")).toBe("");
  });
});
