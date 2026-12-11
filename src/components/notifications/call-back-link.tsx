import { Phone } from "lucide-react";
import { formatPhone } from "@/lib/format";

/** The number to call, as a tap-to-call link. It sits beside a row's link, never inside it. Owners and managers only (the data is not sent to staff). */
export function CallBackLink({ phone, className }: { phone: string; className?: string }) {
  return (
    <a
      href={`tel:${phone}`}
      data-testid="call-back-link"
      className={`inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${className ?? ""}`}
    >
      <Phone className="size-4" aria-hidden="true" />
      <span className="tabular">Call {formatPhone(phone)}</span>
    </a>
  );
}
