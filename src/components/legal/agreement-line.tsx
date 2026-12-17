import { PRIVACY_URL, TERMS_URL } from "@/lib/legal";

const LINK = "underline underline-offset-4";

/** The one-line agreement under the sign-up button and above Subscribe. Agreement is by continuing: no checkbox. */
export function AgreementLine({ className }: { className?: string }) {
  return (
    <p className={className ?? "text-sm text-muted-foreground"}>
      By continuing you agree to the{" "}
      <a href={TERMS_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
        Terms
      </a>{" "}
      and{" "}
      <a href={PRIVACY_URL} target="_blank" rel="noopener noreferrer" className={LINK}>
        Privacy Policy
      </a>
      .
    </p>
  );
}
