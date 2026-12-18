"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { clearProviderKey, saveProviderKey, testProviderKeys } from "@/modules/platform/actions";
import { CLEAR_FAILED, fieldStateText, saveMessage, type FieldState, type ProviderDef } from "@/modules/platform/keys-model";

/**
 * One provider: its write-only fields (always empty; the stored value is never sent to the page), Save and Test connection.
 * One always-mounted status region carries every message (L-015). The page refreshes after each action (the server action
 * revalidates it), so the stored lines and the checklist change at once.
 */
export function ProviderCard({ provider, states, tested }: { provider: ProviderDef; states: Record<string, FieldState>; tested: { ok: boolean } | null }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [clearing, setClearing] = useState<{ name: string; label: string } | null>(null);
  const typed = provider.fields.filter((f) => (values[f.name] ?? "").trim() !== "");
  const needsSet = provider.testNeeds.filter((n) => states[n]?.kind === "unset");
  const testReason = busy ? "Working." : typed.length > 0 ? "Save first: the test uses saved values." : needsSet.length > 0 ? "Set the values above first." : null;
  const saveReason = busy ? "Working." : typed.length === 0 ? "Type a value to save." : null;

  function say(text: string, isFailure: boolean) {
    setMessage(text);
    setFailed(isFailure);
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (saveReason) return;
    setBusy("save");
    say("", false);
    const saved: string[] = [];
    try {
      for (const f of typed) {
        const r = await saveProviderKey({ name: f.name, value: values[f.name]! });
        if (!r.ok) {
          say(`${saved.length ? `Saved ${saved.join(", ")}. ` : ""}${f.label} was not saved. ${r.message}`, true);
          return;
        }
        saved.push(f.label);
        setValues((v) => ({ ...v, [f.name]: "" })); // gone from the page as soon as it is stored
      }
      say(`Saved: ${saved.join(", ")}. Run Test connection to check it.`, false);
    } catch {
      say(saveMessage("failed"), true);
    } finally {
      setBusy(null);
    }
  }

  async function clear() {
    if (!clearing) return;
    const { name, label } = clearing;
    setClearing(null);
    setBusy("save");
    say("", false);
    try {
      const r = await clearProviderKey({ name });
      say(r.ok ? `Cleared: ${label}.` : `${label} was not cleared. ${r.message}`, !r.ok);
    } catch {
      say(CLEAR_FAILED, true);
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    if (testReason) return;
    setBusy("test");
    say("", false);
    try {
      const r = await testProviderKeys(provider.id);
      say(r.message, !r.ok);
    } catch {
      say("The test could not run. Try again.", true);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-labelledby={`k-${provider.id}`} className="rounded-lg border bg-card p-4 md:p-6" data-testid={`keys-card-${provider.id}`}>
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 id={`k-${provider.id}`} className="text-base font-semibold">
          {provider.label}
        </h2>
        <p className="text-sm text-muted-foreground">{tested === null ? "Not tested since the last save" : tested.ok ? "Last test passed" : "Last test failed"}</p>
      </div>
      <p className="mt-1 text-sm text-muted-foreground">{provider.testNote}</p>
      <form onSubmit={save} className="mt-4 flex flex-col gap-5" noValidate aria-busy={busy !== null}>
        {provider.fields.map((f) => (
          <div key={f.name} className="grid gap-1.5">
            <Label htmlFor={`f-${f.name}`}>{f.label}</Label>
            <Input
              id={`f-${f.name}`}
              name={f.name}
              type={f.secret ? "password" : "text"}
              autoComplete="off"
              autoCapitalize="off"
              spellCheck={false}
              value={values[f.name] ?? ""}
              onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
              aria-describedby={`d-${f.name}`}
              placeholder="Enter a new value to replace it"
              className="h-11"
            />
            <p id={`d-${f.name}`} className="text-sm text-muted-foreground">
              <span data-testid={`state-${f.name}`} className="font-medium text-foreground">
                {fieldStateText(states[f.name] ?? { kind: "unset" })}
              </span>
              {". "}
              {f.hint}
            </p>
            {states[f.name]?.kind === "stored" && (
              <Button type="button" variant="outline" className="min-h-11 w-fit" disabled={busy !== null} onClick={() => setClearing({ name: f.name, label: f.label })}>
                Clear {f.label}
              </Button>
            )}
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" className="min-h-11" disabled={saveReason !== null} aria-describedby={`why-${provider.id}`}>
            {busy === "save" ? "Saving…" : "Save"}
          </Button>
          <Button type="button" variant="outline" className="min-h-11" disabled={testReason !== null} aria-describedby={`why-${provider.id}`} onClick={test}>
            {busy === "test" ? "Testing…" : "Test connection"}
          </Button>
          <p id={`why-${provider.id}`} className="text-sm text-muted-foreground">
            {[saveReason, testReason].filter((r) => r && r !== "Working.").join(" ")}
          </p>
        </div>
        <div role="status" data-testid={`keys-status-${provider.id}`} className={failed ? "text-sm text-destructive" : "text-sm"}>
          {busy ? (busy === "save" ? "Saving." : "Testing. Nothing is charged, sent or called.") : message}
        </div>
      </form>
      <Dialog open={clearing !== null} onOpenChange={(o) => !o && setClearing(null)}>
        <DialogContent aria-describedby={`clear-desc-${provider.id}`}>
          <DialogHeader>
            <DialogTitle>Clear {clearing?.label}?</DialogTitle>
            <DialogDescription id={`clear-desc-${provider.id}`}>
              The saved value is removed. If hosting holds a value for it, that one is used again.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setClearing(null)}>
              Keep it
            </Button>
            <Button type="button" variant="destructive" className="min-h-11" onClick={() => void clear()}>
              Clear it
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
