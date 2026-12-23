"use client";

import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { useRef, useState } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { setEmailPref } from "@/modules/notifications/actions";
import { KIND_INFO, emailStatusLine, failureText, type NotificationKind } from "@/modules/notifications/present";
import type { EffectivePref, MemberPhone } from "@/modules/notifications/queries";
import { PushSwitch } from "./push-switch";
import { TextAlerts } from "./text-alerts";
import { Toggle } from "./toggle";
import { useNotice } from "./use-notice";

/**
 * Settings for alerts: the email status, the one text switch for urgent calls, and one email switch per kind.
 * Each switch saves by itself and says so, with an Undo. One status region for the whole screen (L-015).
 */
export function NotificationSettings({
  prefs,
  email,
  isLead,
  senderState,
  phone,
  pushKey,
}: {
  prefs: EffectivePref[];
  email: { address: string | null; connected: boolean };
  isLead: boolean;
  senderState: string;
  phone: MemberPhone | null;
  /** The public key for this environment, or null when push is not set up. Owners and managers only. */
  pushKey: string | null;
}) {
  const { notify, region } = useNotice();
  const tenantId = useTenantStamp();
  const [emailOn, setEmailOn] = useState<Record<string, boolean>>(() => Object.fromEntries(prefs.map((p) => [p.kind, p.email])));
  const smsOn = prefs.find((p) => p.kind === "urgent_call")?.sms ?? false;
  // Staff are only ever sent the jobs assigned to them; owners and managers get every kind.
  const shownPrefs = isLead ? prefs : prefs.filter((p) => p.kind === "new_job");
  // Wants texts but none can go: the urgent alert is emailed whatever this switch says (the database does it).
  const urgentForced = isLead && smsOn && phone?.state !== "verified";

  // One save at a time per switch: two overlapping ones would each put back its own previous value. The ref is what
  // the toast's Undo reads (an earlier draw made it); the state is what the switch shows.
  const saving = useRef(new Set<NotificationKind>());
  const [busy, setBusy] = useState<Partial<Record<NotificationKind, boolean>>>({});

  async function save(kind: NotificationKind, on: boolean) {
    saving.current.add(kind);
    setBusy((s) => ({ ...s, [kind]: true }));
    const r = await setEmailPref({ tenantId, kind, email: on }).catch(() => ({ ok: false as const, code: "failed" as const }));
    saving.current.delete(kind);
    setBusy((s) => ({ ...s, [kind]: false }));
    return r;
  }

  async function flip(kind: NotificationKind, next: boolean) {
    if (saving.current.has(kind)) return;
    setEmailOn((s) => ({ ...s, [kind]: next }));
    const r = await save(kind, next);
    if (!r.ok) {
      setEmailOn((s) => ({ ...s, [kind]: !next }));
      notify(failureText(r.code), { failure: true });
      return;
    }
    notify(`${KIND_INFO[kind].name}: email ${next ? "on" : "off"}.`, {
      undo: async () => {
        if (saving.current.has(kind)) return false;
        const back = await save(kind, !next);
        if (back.ok) setEmailOn((s) => ({ ...s, [kind]: !next }));
        return back.ok;
      },
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-8">
      <section aria-labelledby="email-heading" className="flex flex-col gap-2">
        <h2 id="email-heading" className="text-lg font-semibold">
          Email
        </h2>
        <p className="text-sm" data-testid="email-status">
          <span className="text-muted-foreground">Status: </span>
          <span className="font-medium">{emailStatusLine(email.connected)}</span>
        </p>
        {email.address && (
          <p className="text-sm break-words">
            <span className="text-muted-foreground">Alerts go to: </span>
            <span className="font-medium">{email.address}</span>
          </p>
        )}
        {!email.connected && <p className="text-sm text-muted-foreground">Until email is connected, alerts stay in the app. Your switches below are saved.</p>}
      </section>

      {isLead ? (
        <section aria-labelledby="text-heading" className="flex flex-col gap-3">
          <h2 id="text-heading" className="text-lg font-semibold">
            Text alerts
          </h2>
          <TextAlerts senderState={senderState} phone={phone} smsOn={smsOn} notify={notify} />
        </section>
      ) : (
        <p className="text-sm text-muted-foreground">Text and push alerts are for owners and managers.</p>
      )}

      {isLead && (
        <section aria-labelledby="push-heading" className="flex flex-col gap-3">
          <h2 id="push-heading" className="text-lg font-semibold">
            Push alerts
          </h2>
          <PushSwitch pushKey={pushKey} notify={notify} />
        </section>
      )}

      <section aria-labelledby="kinds-heading" className="flex min-w-0 flex-col gap-3">
        <h2 id="kinds-heading" className="text-lg font-semibold">
          Which alerts email you
        </h2>
        <div className="overflow-hidden rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Alert</TableHead>
                <TableHead className="w-24 text-right">Email</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shownPrefs.map((p) => {
                const info = KIND_INFO[p.kind];
                const nameId = `kind-${p.kind}`;
                return (
                  <TableRow key={p.kind} data-testid={`pref-${p.kind}`}>
                    <TableCell className="min-w-0 whitespace-normal">
                      <p id={nameId} className="text-sm font-medium break-words">
                        {info.name}
                      </p>
                      <p className="text-sm break-words text-muted-foreground">{info.sentence}</p>
                      {p.kind === "urgent_call" && urgentForced && (
                        <p className="text-sm break-words text-muted-foreground">Always on while texts cannot reach you.</p>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <Toggle
                        aria-labelledby={nameId}
                        checked={(p.kind === "urgent_call" && urgentForced) || (emailOn[p.kind] ?? false)}
                        disabled={p.kind === "urgent_call" && urgentForced}
                        busy={busy[p.kind]}
                        onCheckedChange={(next) => void flip(p.kind, next)} />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </section>
      {region}
    </div>
  );
}
