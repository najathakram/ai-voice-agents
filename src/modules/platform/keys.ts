import "server-only";
import { createClient } from "@/lib/supabase/server";
import { parseKey } from "@/server/crypto";
import { serverEnv } from "@/server/env";
import { pasteUrls } from "./keys-urls";
import { fieldState, hostingChecks, parseKeysStatus, providerChecks, PROVIDERS, readOnlyLines, type CheckLine, type FieldState, type HostingFacts, type ProviderDef } from "./keys-model";

export interface KeysPage {
  checklist: { providers: CheckLine[]; hosting: CheckLine[]; readOnly: { label: string; value: string }[]; urls: { label: string; url: string }[] | null };
  cards: { provider: ProviderDef; states: Record<string, FieldState>; test: { ok: boolean; at: string } | null }[];
}

function keyRootValid(key: string | undefined): boolean {
  try {
    parseKey(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Everything /admin/keys shows, on the admin's OWN client (the database refuses anyone else) plus the hosting environment
 * for "Set in hosting". Only names, last four characters and who saved: never a value. Null when the status cannot be read
 * (the page says so, and names the migrations: the table is missing until they are applied).
 */
export async function loadKeysPage(): Promise<KeysPage | null> {
  const { data, error } = await (await createClient()).rpc("platform_secrets_status");
  const status = error ? null : parseKeysStatus(data);
  if (!status) return null;
  const env = serverEnv();
  const hostingHas = (name: string) => Boolean((env as Record<string, unknown>)[name]);
  const h: HostingFacts = {
    appEnv: env.APP_ENV,
    textsLive: env.TEXTS_LIVE,
    appBaseUrl: env.APP_BASE_URL,
    keyRootValid: keyRootValid(env.TOKEN_ENCRYPTION_KEY),
    cronSecretSet: Boolean(env.CRON_SECRET),
    jobSecretSet: Boolean(env.JOB_RUNNER_SECRET),
    alertEmailSet: Boolean(env.PLATFORM_ALERT_EMAIL),
  };
  return {
    checklist: { providers: providerChecks(status, hostingHas), hosting: hostingChecks(h), readOnly: readOnlyLines(h), urls: pasteUrls(h.appBaseUrl) },
    cards: PROVIDERS.map((provider) => ({
      provider,
      states: Object.fromEntries(provider.fields.map((f) => [f.name, fieldState(f.name, status, hostingHas)])),
      test: status.tests.find((t) => t.provider === provider.id) ?? null,
    })),
  };
}

export { keyRootValid };
