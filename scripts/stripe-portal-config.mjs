// Creates the ONE Stripe customer portal configuration of a Stripe mode. Run by a person, never at request time:
//   node --env-file=.env.local scripts/stripe-portal-config.mjs           test mode, STRIPE_SECRET_KEY is sk_test_...
//   node --env-file=<live env> scripts/stripe-portal-config.mjs --live    live mode, sk_live_..., only once live payments are approved
// A live key without --live, or --live without a live key, is refused and nothing is created. No part of the key is printed.
// Allowed: update payment method, invoice history, cancel at period end. Everything else (plan switching, pause,
// customer detail edits) stays off. Prints the configuration id; store it on the plan row:
//   update public.billing_plans set portal_configuration_id = '<id>' where code = 'standard';
import path from "node:path";
import { fileURLToPath } from "node:url";
import Stripe from "stripe";

/** Which key this run may use: `{ idempotencyKey }`, or `{ error }`. Pure, and the message never holds any of the key. */
export function checkPortalKey(key, args) {
  if (!key) return { error: "STRIPE_SECRET_KEY is not set. Nothing was created." };
  const live = args.includes("--live");
  if (live && !key.startsWith("sk_live_")) {
    return { error: "Refusing to run: --live needs a LIVE mode secret key (sk_live_...). Nothing was created." };
  }
  if (!live && !key.startsWith("sk_test_")) {
    return { error: "Refusing to run: without --live only a TEST mode secret key (sk_test_...) is taken. For live mode add --live. Nothing was created." };
  }
  return { idempotencyKey: live ? "portal-config:live:v1" : "portal-config:v1" };
}

async function main() {
  const key = process.env.STRIPE_SECRET_KEY;
  const { error, idempotencyKey } = checkPortalKey(key, process.argv.slice(2));
  if (error) {
    console.error(error);
    process.exitCode = 1;
    return;
  }

  const stripe = new Stripe(key, { apiVersion: "2026-11-18.endive" });
  let configuration;
  try {
    configuration = await stripe.billingPortal.configurations.create({
      name: "oiee customer portal",
      features: {
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
        subscription_cancel: { enabled: true, mode: "at_period_end" },
        subscription_update: { enabled: false },
        subscription_pause: { enabled: false },
        customer_update: { enabled: false },
      },
    },
    // A second run returns the same configuration instead of creating another one.
    { idempotencyKey });
  } catch (e) {
    // Only a bad-request message is shown: Stripe's sign-in errors quote part of the key.
    console.error(`Stripe request failed: ${e?.type === "StripeInvalidRequestError" ? e.message : (e?.type ?? "unknown error")}`);
    process.exitCode = 1;
    return;
  }
  console.log(`Portal configuration created: ${configuration.id}`);
  console.log(`Default configuration: ${configuration.is_default}`);
  console.log(`Next: update public.billing_plans set portal_configuration_id = '${configuration.id}' where code = 'standard';`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
