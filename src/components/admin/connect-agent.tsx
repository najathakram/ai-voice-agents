"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatPhone } from "@/lib/format";
import { connectAgent, repairConnection } from "@/modules/platform/actions";
import { CONNECT_MESSAGES, confirmOutcome, E164, type ConnectState } from "@/modules/receptionist/connect-model";

/**
 * "Phone and agent" on the business page. It always shows the real state: not connected (one number field and Connect), connected
 * (the number, the agent status, the steps still done by hand, a field to change the number, Repair connection), connected
 * but without a live tool credential (the connection did not finish; publishing is refused), or switched off (no form). A
 * missing Phonic key adds a sentence and a link and hides the controls. Every change goes through one confirm step. One
 * always-mounted status region (L-015).
 */
export function ConnectAgent({
  tenantId,
  name,
  state,
}: {
  tenantId: string;
  name: string;
  state: ConnectState | null;
}) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [open, setOpen] = useState<"connect" | "repair" | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const connected = state?.agent?.status === "active";
  const off = state?.agent?.status === "disabled";
  const number = value.trim();
  const valid = E164.test(number);

  if (!state) {
    return (
      <section aria-labelledby="phone-agent" className="rounded-lg border bg-card p-4 md:p-6" data-testid="connect-section">
        <h2 id="phone-agent" className="text-base font-semibold">Phone and agent</h2>
        <p className="mt-2 text-sm text-muted-foreground" data-testid="connect-error">This could not be read. Reload the page. If it keeps happening, check that every database migration has been applied.</p>
      </section>
    );
  }

  function ask(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    if (!valid) {
      setFailed(true);
      setMessage(CONNECT_MESSAGES.invalid_number);
      field.current?.focus();
      return;
    }
    setMessage("");
    setOpen("connect");
  }

  async function confirm() {
    if (busy || !open) return;
    const mode = open;
    setBusy(true);
    const out = await confirmOutcome(() => (mode === "repair" ? repairConnection(tenantId) : connectAgent(tenantId, number)));
    setOpen(null);
    setFailed(out.failed);
    setMessage(out.message);
    if (!out.failed) {
      setValue("");
    }
    router.refresh();
    setBusy(false);
  }

  return (
    <section aria-labelledby="phone-agent" className="flex max-w-xl flex-col gap-3 rounded-lg border bg-card p-4 md:p-6" data-testid="connect-section">
      <h2 id="phone-agent" className="text-base font-semibold">Phone and agent</h2>
      <p className="text-sm" data-testid="connect-state">
        {off ? "Switched off." : connected ? (state.agent?.credential ? "Connected." : "Connected, but the connection did not finish.") : "Not connected."}
      </p>
      {off && <p className="text-sm text-muted-foreground" data-testid="connect-off">This business&apos;s agent is switched off, so nothing can be connected or changed here.</p>}
      {connected && !state.agent?.credential && (
        <p className="text-sm text-destructive" data-testid="connect-unfinished">
          {state.number ? "The tools are not ready, so the owner cannot publish. Use Repair connection to finish it." : "The tools are not ready, so the owner cannot publish. Link a number first (type it below), then use Repair connection."}
        </p>
      )}
      {connected && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm" data-testid="connect-facts">
          <dt className="text-muted-foreground">Number</dt>
          <dd data-testid="connect-number">{state.number ? formatPhone(state.number) : "None linked"}</dd>
          <dt className="text-muted-foreground">Agent</dt>
          <dd data-testid="connect-agent">{state.agent?.published ? "Active and published" : "Active, not published yet: callers hear that the business cannot take the call"}</dd>
        </dl>
      )}
      {connected && (
        <div data-testid="connect-steps">
          <h3 className="text-sm font-semibold">Steps left, done by a person</h3>
          <ol className="mt-1 list-decimal pl-5 text-sm">
            <li>In Twilio, point the number at Phonic (SIP trunk origination, as in the Phonic number guide). Nothing here changes Twilio or any routing.</li>
            <li>The owner opens Settings, Receptionist, and publishes.</li>
          </ol>
        </div>
      )}
      {!state.key && !off && (
        <p className="text-sm" data-testid="connect-no-key">
          The Phonic key is not saved yet, so nothing can be connected or changed.{" "}
          <Link href="/admin/keys" className="underline underline-offset-4">Add it on Provider keys</Link>.
        </p>
      )}
      {state.key && !off && (
        <>
          <form onSubmit={ask} className="flex flex-col gap-3 border-t pt-3" noValidate>
            <div className="grid gap-2">
              <Label htmlFor="connect-number">{connected ? "Change the number" : "Phone number to connect"}</Label>
              <Input
                id="connect-number"
                ref={field}
                type="tel"
                inputMode="tel"
                autoComplete="off"
                placeholder="+15125550100"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                aria-describedby="connect-help"
                className="h-11 text-base md:text-sm"
              />
              <p id="connect-help" className="text-sm text-muted-foreground">With a plus sign and country code. This is the number callers will be sent to, not the business&apos;s own number.</p>
            </div>
            <Button type="submit" className="min-h-11 self-start" disabled={busy}>
              {connected ? "Change number" : "Connect"}
            </Button>
          </form>
          {connected && state.number && (
            <Button type="button" variant="outline" className="min-h-11 self-start" disabled={busy} onClick={() => { setMessage(""); setOpen("repair"); }}>
              Repair connection
            </Button>
          )}
        </>
      )}
      <p role="status" data-testid="connect-status" className={failed ? "min-h-5 text-sm text-destructive" : "min-h-5 text-sm"}>
        {message}
      </p>
      <Dialog open={open !== null} onOpenChange={(o) => !busy && setOpen(o ? open : null)}>
        <DialogContent onCloseAutoFocus={(e) => { e.preventDefault(); field.current?.focus(); }}>
          <DialogHeader>
            <DialogTitle>{open === "repair" ? `Repair the connection for ${name}?` : connected ? `Change the number for ${name}?` : `Connect ${name}?`}</DialogTitle>
            <DialogDescription>
              {open === "repair"
                ? "This makes a new private key and writes it into every tool of this business at Phonic. Calls in progress may lose their tools for a moment. The live prompt, greeting and tool list are not touched."
                : connected
                  ? `The number ${formatPhone(number)} replaces the current one on the Phonic agent. Nothing is changed in Twilio and no routing changes.`
                  : `This creates a Phonic agent for ${name} that tells callers the business cannot take the call right now, attaches ${formatPhone(number)} to it, and writes a private key into this business's tools. It takes no details from callers. It does not touch Twilio, buy a number or change any routing. The owner publishes the real answers later.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2 sm:gap-2">
            <Button type="button" variant="outline" className="min-h-11" disabled={busy} onClick={() => setOpen(null)}>Cancel</Button>
            <Button type="button" className="min-h-11" disabled={busy} onClick={confirm}>{busy ? "Working…" : open === "repair" ? "Repair" : connected ? "Change number" : "Connect"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
