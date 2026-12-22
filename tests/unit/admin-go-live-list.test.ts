import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { GoLiveList } from "@/components/admin/go-live-list";
import type { GoLiveStep } from "@/modules/platform/model";

const steps = (done: boolean): GoLiveStep[] => [
  { key: "owner", label: "Owner has joined", done, detail: "d1", href: "#owner" },
  { key: "phone", label: "Phone number connected", done, detail: "d2", href: "#phone" },
  { key: "published", label: "Receptionist published", done, detail: "d3" },
];
const html = (done: boolean) => renderToStaticMarkup(createElement(GoLiveList, { steps: steps(done) }));
const count = (s: string, part: string) => s.split(part).length - 1;

describe("GoLiveList", () => {
  it("nothing done: three To do rows, links to the steps done on this page and the warning line", () => {
    const out = html(false);
    expect(out).toContain("Before going live");
    expect(count(out, " To do.")).toBe(3);
    expect(out).toContain('href="#owner"');
    expect(out).toContain('href="#phone"');
    // Publishing is the owner's job on their own Receptionist page: nowhere to link to here.
    expect(count(out, "<a ")).toBe(2);
    expect(out).toContain("You can activate before these are done, but callers may not be answered.");
  });
  it("all done: three Done rows, no links and the test call line", () => {
    const out = html(true);
    expect(count(out, " Done.")).toBe(3);
    expect(out).not.toContain("<a ");
    expect(out).toContain("All three are done. Make a test call, then activate.");
  });
});
