"use client";

import { useEffect, useMemo, useState } from "react";
import { useTenantStamp } from "@/components/app-shell/tenant-stamp";
import { setPushDetail } from "@/modules/notifications/actions";
import { failureText } from "@/modules/notifications/present";
import { browserApi, readPushEnv } from "./push-browser";
import { PUSH_COPY, currentEndpoint, disabledReason, syncOnLoad, turnOff, turnOn, type PushEnv, type PushState } from "./push-client";
import { Toggle } from "./toggle";
import type { Notice } from "./use-notice";

const OFF: PushState = { on: false, showCaller: false };

/**
 * "Alerts on this device": one switch for every business the person leads, and, once it is on, the per-device switch
 * "Show who called on the lock screen" (off unless the person turns it on). The switch is its own undo, so there is no
 * Undo toast. A disabled switch says why in the line under it. Permission is re-read when the tab comes back.
 */
export function PushSwitch({ pushKey, notify }: { pushKey: string | null; notify: Notice }) {
  const [env, setEnv] = useState<PushEnv | null>(null);
  const [state, setState] = useState<PushState>(OFF);
  const [busy, setBusy] = useState(false);
  const [callerBusy, setCallerBusy] = useState(false);
  const tenantId = useTenantStamp();
  const api = useMemo(() => browserApi(tenantId), [tenantId]);

  useEffect(() => {
    let alive = true;
    void (async () => {
      const e = readPushEnv(pushKey !== null);
      const s = pushKey !== null && disabledReason(e) === null ? await syncOnLoad(api, pushKey) : OFF;
      if (alive) {
        setEnv(e);
        setState(s);
      }
    })();
    const recheck = () => {
      if (document.visibilityState === "visible") setEnv(readPushEnv(pushKey !== null));
    };
    document.addEventListener("visibilitychange", recheck);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [pushKey, api]);

  const reason = env ? disabledReason(env) : null;

  async function flip(next: boolean) {
    if (!pushKey) return;
    setBusy(true);
    try {
      if (next) {
        const r = await turnOn(api, pushKey);
        if (r === "failed") return notify(failureText("failed"), { failure: true });
        if (r === "not_granted") return notify(PUSH_COPY.notTurnedOn, { failure: true });
        setState(r);
        return notify(PUSH_COPY.on);
      }
      await turnOff(api);
      setState(OFF);
      notify(PUSH_COPY.off);
    } catch {
      notify(failureText("failed"), { failure: true });
    } finally {
      setBusy(false);
      setEnv(readPushEnv(true));
    }
  }

  async function flipCaller(next: boolean) {
    if (callerBusy) return;
    setCallerBusy(true);
    setState((s) => ({ ...s, showCaller: next }));
    const failed = { ok: false as const, code: "failed" as const };
    const r = await currentEndpoint(api)
      .then((endpoint) => (endpoint ? setPushDetail({ tenantId, endpoint, show: next }) : failed))
      .catch(() => failed);
    setCallerBusy(false);
    if (!r.ok) {
      setState((s) => ({ ...s, showCaller: !next }));
      notify(failureText(r.code), { failure: true });
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <p id="push-label" className="text-sm font-medium">
            Alerts on this device
          </p>
          <p id="push-help" className="text-sm text-muted-foreground">
            Urgent calls, calls that need you and booked visits, for every business you manage.
          </p>
          {reason && (
            <p id="push-reason" className="text-sm text-muted-foreground" data-testid="push-reason">
              {reason}
            </p>
          )}
          {state.notice && <p className="text-sm text-muted-foreground">{state.notice}</p>}
        </div>
        <Toggle
          aria-labelledby="push-label"
          describedBy={reason ? "push-help push-reason" : "push-help"}
          checked={state.on}
          disabled={env === null || reason !== null || busy}
          onCheckedChange={(next) => void flip(next)}
        />
      </div>
      {state.on && (
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <p id="push-caller-label" className="text-sm font-medium">
              Show who called on the lock screen
            </p>
            <p id="push-caller-help" className="text-sm text-muted-foreground">
              Anyone who can see this phone&apos;s lock screen will see the caller&apos;s name or number.
            </p>
          </div>
          <Toggle aria-labelledby="push-caller-label" describedBy="push-caller-help" checked={state.showCaller} busy={callerBusy} onCheckedChange={(next) => void flipCaller(next)} />
        </div>
      )}
    </div>
  );
}
