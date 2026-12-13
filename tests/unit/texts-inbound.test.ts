import { describe, expect, it } from "vitest";
import { matchOptOut } from "@/modules/texts/optout-words";
import { buildInboundPayload, buildStatusPayload } from "@/modules/texts/inbound";
import { mapTwilioStatus, parseSenderParam, parseStatusParam, buildStatusCallbackUrl } from "@/modules/texts/status";

const base = { MessageSid: "SM" + "a".repeat(32), MessagingServiceSid: "MG" + "b".repeat(32), From: "+15125550142", To: "+15125550100" };

describe("inbound text payload", () => {
  it("PARAR with no OptOutType sets opt_out_match", () => {
    const p = buildInboundPayload({ ...base, Body: "PARAR" });
    expect(p?.opt_out_type).toBeNull();
    expect(p?.opt_out_match).toBe("keyword_app");
  });

  it("body is never in the inbox payload", () => {
    const secret = "my gas smells please call me about the Johnson address";
    const p = buildInboundPayload({ ...base, Body: secret, OptOutType: "STOP" });
    expect(JSON.stringify(p)).not.toContain("Johnson");
    expect(Object.keys(p ?? {}).sort()).toEqual(["from", "messaging_service_sid", "message_sid", "opt_out_match", "opt_out_type", "to"].sort());
    expect(p?.opt_out_type).toBe("STOP");
  });

  it("an ordinary reply matches nothing; START and HELP are carried as sent by Twilio", () => {
    expect(buildInboundPayload({ ...base, Body: "yes thanks" })?.opt_out_match).toBeNull();
    expect(buildInboundPayload({ ...base, Body: "START", OptOutType: "START" })?.opt_out_type).toBe("START");
    expect(buildInboundPayload({ ...base, Body: "x", OptOutType: "bogus" })?.opt_out_type).toBeNull();
  });

  it("an inbound text without sids or numbers is refused", () => {
    expect(buildInboundPayload({ Body: "STOP" })).toBeNull();
  });
});

describe("matchOptOut", () => {
  it("matches a clear stop request, case and accent folded", () => {
    for (const w of ["STOP", "stop", " Stop. ", "Cancelar", "BAJA", "Detener", "ALTO!", "QUIT", "STOP please", "STOP ALL", "STOP STOP", "Stop texting me", "unsubscribe me", "alto ya", "PARAR por favor", "opt out", "opt-out", "please stop", "please stop texting me", "Stop messaging me", "stop sending me texts", "STOP thanks", "STOP, thank you", "por favor parar", "opt out please", "“opt out”", "🛑 opt out", "un subscribe", "UN-SUBSCRIBE", "PARAR, gracias", "End now", "Cancel all", "please cancel", "cancel, thank you", "gracias por cancelar", "unsubscribe", "optout", "revoke", "end"]) {
      expect(matchOptOut(w)).toBe("keyword_app");
    }
    expect(matchOptOut("CANCELAŔ")).toBe("keyword_app");
  });
  it("does not match a stop word that starts or sits inside an ordinary message", () => {
    for (const w of ["Cancel my appointment Tuesday", "End of day works", "Stop by tomorrow", "please do not stop", "Text me now", "thank you", "the end", "", "   ", "🛑", "...", "baja la tarifa por favor?"]) {
      expect(matchOptOut(w)).toBeNull();
    }
  });
});

describe("status payload and callback url", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  it("keeps sids, status and error code only", () => {
    const p = buildStatusPayload({ MessageSid: base.MessageSid, MessageStatus: "undelivered", ErrorCode: "30007", MessagingServiceSid: base.MessagingServiceSid, To: "+15125550142", Body: "hi" }, `c${id}`);
    expect(p).toEqual({ message_sid: base.MessageSid, messaging_service_sid: base.MessagingServiceSid, message_status: "undelivered", error_code: 30007, d: `c${id}` });
  });
  it("takes the sender from the signed url when the body has none, and prefers the body when it has one", () => {
    const params = { MessageSid: base.MessageSid, MessageStatus: "delivered" };
    expect(buildStatusPayload(params, `c${id}`, "MGfromurl01")).toMatchObject({ messaging_service_sid: "MGfromurl01" });
    expect(buildStatusPayload({ ...params, MessagingServiceSid: "MGfrombody1" }, `c${id}`, "MGfromurl01")).toMatchObject({ messaging_service_sid: "MGfrombody1" });
    expect(buildStatusPayload(params, `c${id}`)).toMatchObject({ messaging_service_sid: null });
    const url = buildStatusCallbackUrl("https://app.example.test", "d", id, "MGfromurl01");
    expect(url).toBe(`https://app.example.test/api/webhooks/twilio/status?d=d${id}&m=MGfromurl01`);
    expect(parseSenderParam(new URL(url).searchParams.get("m"))).toBe("MGfromurl01");
    expect(parseSenderParam("MG bad&x")).toBeNull();
    expect(buildStatusCallbackUrl("https://app.example.test", "d", id, "bad sid")).toBe(`https://app.example.test/api/webhooks/twilio/status?d=d${id}`);
  });
  it("maps only the statuses we act on", () => {
    expect(mapTwilioStatus("Delivered")).toBe("delivered");
    expect(mapTwilioStatus("queued")).toBeNull();
    expect(mapTwilioStatus("sending")).toBeNull();
  });
  it("round trips the ?d= parameter", () => {
    const url = buildStatusCallbackUrl("https://app.example.test/", "c", id);
    expect(url).toBe(`https://app.example.test/api/webhooks/twilio/status?d=c${id}`);
    expect(parseStatusParam(new URL(url).searchParams.get("d"))).toEqual({ table: "c", id });
    expect(parseStatusParam("x" + id)).toBeNull();
    expect(parseStatusParam("c123")).toBeNull();
  });
});
