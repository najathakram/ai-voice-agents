import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/modules/platform/actions", () => ({ connectAgent: async () => ({ ok: false, message: "unused" }), repairConnection: async () => ({ ok: false, message: "unused" }) }));

import { ConnectAgent } from "@/components/admin/connect-agent";

const render = (state: Parameters<typeof ConnectAgent>[0]["state"]) => renderToStaticMarkup(createElement(ConnectAgent, { tenantId: "t", name: "Acme", state }));

describe("Phone and agent section states", () => {
  it("missing Phonic key, not connected: the sentence and the link, the real state, no field and no button", () => {
    const html = render({ key: false, agent: null, number: null });
    expect(html).toContain("Not connected.");
    expect(html).toContain("The Phonic key is not saved yet");
    expect(html).toContain('href="/admin/keys"');
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<input");
  });

  it("missing Phonic key but connected: the real state still shows (number, agent), with no control", () => {
    const html = render({ key: false, agent: { status: "active", published: true, credential: true }, number: "+15125550142" });
    expect(html).toContain("Connected.");
    expect(html).toContain("Active and published");
    expect(html).toContain("The Phonic key is not saved yet");
    expect(html).not.toContain("<button");
    expect(html).not.toContain("Repair connection");
  });

  it("not connected (no agent, or a draft one): the number field and Connect", () => {
    for (const agent of [null, { status: "draft", published: false, credential: false }]) {
      const html = render({ key: true, agent, number: null });
      expect(html).toContain("Not connected.");
      expect(html).toContain("Phone number to connect");
      expect(html).toContain(">Connect<");
      expect(html).not.toContain("Steps left");
      expect(html).not.toContain("Repair connection");
    }
  });

  it("connected: the number, the agent state, the manual steps, Change number and Repair connection", () => {
    const html = render({ key: true, agent: { status: "active", published: false, credential: true }, number: "+15125550142" });
    expect(html).toContain("Connected.");
    expect(html).not.toContain("did not finish");
    expect(html).toContain("not published yet");
    expect(html).toContain("Steps left");
    expect(html).toContain("point the number at Phonic");
    expect(html).toContain("Change number");
    expect(html).toContain("Repair connection");
    expect(render({ key: true, agent: { status: "active", published: true, credential: true }, number: null })).toContain("Active and published");
  });

  it("connected with no number linked: Repair is not offered (it needs a number); the field links one and the sentence says so", () => {
    const html = render({ key: true, agent: { status: "active", published: false, credential: false }, number: null });
    expect(html).not.toContain("Repair connection</button>");
    expect(html).toContain("None linked");
    expect(html).toContain("Link a number first");
    expect(html).toContain("Change the number");
  });

  it("connected without a live tool credential: says the connection did not finish and that publishing is off until repaired", () => {
    const html = render({ key: true, agent: { status: "active", published: false, credential: false }, number: "+15125550142" });
    expect(html).toContain("the connection did not finish");
    expect(html).toContain("the owner cannot publish");
    expect(html).toContain("Repair connection");
  });

  it("a disabled agent: says it is switched off and hides the form and every button", () => {
    const html = render({ key: true, agent: { status: "disabled", published: false, credential: true }, number: "+15125550142" });
    expect(html).toContain("Switched off.");
    expect(html).toContain("switched off, so nothing can be connected");
    expect(html).not.toContain("<input");
    expect(html).not.toContain("<button");
  });

  it("unreadable state: says so, no button", () => {
    const html = render(null);
    expect(html).toContain("could not be read");
    expect(html).not.toContain("<button");
  });
});
