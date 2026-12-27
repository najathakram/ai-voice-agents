"use client";
import { useState } from "react";

/** The address link needs a mail app; copying works without one. */
export function CopyEmail({ email }: { email: string }) {
  const [said, setSaid] = useState("");
  const copy = async () => {
    setSaid(""); // a second copy is said again
    try {
      await navigator.clipboard.writeText(email);
      setSaid("Copied");
    } catch {
      setSaid("Could not copy. Select the address instead.");
    }
  };
  return (
    <>
      <button type="button" onClick={() => void copy()} className="inline-flex min-h-11 items-center rounded-xl px-4 text-base font-bold ring-1 ring-border hover:bg-secondary">Copy address</button>
      <span role="status" className="text-base font-normal text-muted-foreground">{said}</span>
    </>
  );
}
