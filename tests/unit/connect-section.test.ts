import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => {} }) }));
vi.mock("@/modules/platform/actions", () => ({ connectAgent: async () => ({ ok: false, message: "unused" }) }));

import { ConnectAgent } from "@/components/admin/connect-agent";

const render = (state: Parameters<typeof ConnectAgent>[0]["state"]) => renderToStaticMarkup(createElement(ConnectAgent, { tenantId: "t", name: "Acme", state }));

describe("Phone and agent section states", () => {
  it("missing Phonic key: a sentence and a link to /admin/keys, no field and no button", () => {
    const html = render({ key: false, agent: null, number: null });
    expect(html).toContain("The Phonic key is not saved yet");
    expect(html).toContain('href="/admin/keys"');
    expect(html).not.toContain("<button");
    expect(html).not.toContain("<input");
  });

  it("not connected (no agent, or a draft one): the number field and Connect", () => {
    for (const agent of [null, { status: "draft", published: false }]) {
      const html = render({ key: true, agent, number: null });
      expect(html).toContain("Not connected.");
      expect(html).toContain("Phone number to connect");
      expect(html).toContain(">Connect<");
      expect(html).not.toContain("Steps left");
    }
  });

  it("connected: the number, the agent state, the manual steps and Change number", () => {
    const html = render({ key: true, agent: { status: "active", published: false }, number: "+15125550142" });
    expect(html).toContain("Connected.");
    expect(html).toContain("not published yet");
    expect(html).toContain("Steps left");
    expect(html).toContain("point the number at Phonic");
    expect(html).toContain("Change number");
    expect(render({ key: true, agent: { status: "active", published: true }, number: null })).toContain("Active and published");
  });

  it("unreadable state: says so, no button", () => {
    const html = render(null);
    expect(html).toContain("could not be read");
    expect(html).not.toContain("<button");
  });
});
