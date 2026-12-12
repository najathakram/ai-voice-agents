"use client";

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createTenant } from "@/modules/platform/actions";
import { platformMessage, slugify, TIMEZONE_OPTIONS } from "@/modules/platform/model";

const selectClass =
  "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60 aria-invalid:border-destructive md:text-sm";

/** New business and the email of its first owner. The owner is invited, never added: they press Join themselves. */
export function NewTenantForm() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugEdited, setSlugEdited] = useState(false);
  const [timezone, setTimezone] = useState("America/New_York");
  const [ownerEmail, setOwnerEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const r = await createTenant({ name, slug, timezone, ownerEmail });
      if (!r.ok) {
        setMessage(platformMessage(r.code));
        return;
      }
      const notice = r.invited ? `invited-${r.emailState}` : "created-no-invite";
      router.replace(`/admin/tenants/${r.tenantId}?notice=${notice}`);
    } catch {
      setMessage(platformMessage("failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex max-w-xl flex-col gap-5" noValidate>
      <div className="grid gap-2">
        <Label htmlFor="t-name">Business name</Label>
        <Input
          id="t-name"
          ref={nameRef}
          value={name}
          maxLength={200}
          autoComplete="off"
          onChange={(e) => {
            setName(e.target.value);
            if (!slugEdited) setSlug(slugify(e.target.value));
          }}
          className="h-11 text-base md:text-sm"
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="t-slug">Short name</Label>
        <Input
          id="t-slug"
          value={slug}
          maxLength={48}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby="t-slug-help"
          onChange={(e) => {
            setSlugEdited(true);
            setSlug(e.target.value.toLowerCase());
          }}
          className="h-11 text-base md:text-sm"
        />
        <p id="t-slug-help" className="text-xs text-muted-foreground">
          Lowercase letters, numbers and hyphens. It cannot be changed later.
        </p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="t-zone">Time zone</Label>
        <select id="t-zone" className={selectClass} value={timezone} onChange={(e) => setTimezone(e.target.value)}>
          {TIMEZONE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <div className="grid gap-2">
        <Label htmlFor="t-owner">First owner email</Label>
        <Input
          id="t-owner"
          type="email"
          value={ownerEmail}
          autoComplete="off"
          aria-describedby="t-owner-help"
          onChange={(e) => setOwnerEmail(e.target.value)}
          className="h-11 text-base md:text-sm"
        />
        <p id="t-owner-help" className="text-xs text-muted-foreground">
          We email an invitation. They become the owner when they press Join.
        </p>
      </div>
      <p role="status" className="min-h-5 text-sm text-destructive">
        {message}
      </p>
      <Button type="submit" className="min-h-11 self-start" disabled={busy}>
        {busy ? "Creating…" : "Create business and invite owner"}
      </Button>
    </form>
  );
}
