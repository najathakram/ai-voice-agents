// Creates the ONE Stripe customer portal configuration (test mode only). Run by a person, never at request time:
//   node --env-file=.env.local scripts/stripe-portal-config.mjs
// Allowed: update payment method, invoice history, cancel at period end. Everything else (plan switching, pause,
// customer detail edits) stays off. Prints the configuration id; store it on the plan row:
//   update public.billing_plans set portal_configuration_id = '<id>' where code = 'standard';
import Stripe from "stripe";

const key = process.env.STRIPE_SECRET_KEY;
if (!key) {
  console.error("STRIPE_SECRET_KEY is not set. Nothing was created.");
  process.exit(1);
}
if (!key.startsWith("sk_test_")) {
  console.error("Refusing to run: this script only works with a Stripe TEST mode key (sk_test_...). Nothing was created.");
  process.exit(1);
}

const stripe = new Stripe(key, { apiVersion: "2026-11-18.endive" });
const configuration = await stripe.billingPortal.configurations.create({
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
{ idempotencyKey: "portal-config:v1" });
console.log(`Portal configuration created: ${configuration.id}`);
console.log(`Default configuration: ${configuration.is_default}`);
console.log(`Next: update public.billing_plans set portal_configuration_id = '${configuration.id}' where code = 'standard';`);
