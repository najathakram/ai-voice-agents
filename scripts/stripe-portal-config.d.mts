export function checkPortalKey(
  key: string | undefined,
  args: string[],
): { error: string; idempotencyKey?: undefined } | { error?: undefined; idempotencyKey: string };
