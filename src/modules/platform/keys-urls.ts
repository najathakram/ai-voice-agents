import "server-only";
import { googleRedirectUri } from "@/modules/scheduling/connect";

/** The addresses to paste into each provider, from APP_BASE_URL. Null with no usable base. */
export function pasteUrls(appBaseUrl: string | undefined): { label: string; url: string }[] | null {
  if (!appBaseUrl) return null;
  const base = appBaseUrl.replace(/\/+$/, "");
  const google = googleRedirectUri(appBaseUrl);
  return [
    { label: "Stripe webhook endpoint", url: `${base}/api/webhooks/stripe` },
    { label: "Phonic webhook", url: `${base}/api/webhooks/phonic` },
    { label: "Twilio inbound messages (the status address is set per message by the app)", url: `${base}/api/webhooks/twilio/inbound` },
    { label: "Google authorized redirect URI", url: google ?? "needs an https APP_BASE_URL" },
  ];
}
