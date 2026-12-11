export function judge(
  stdout: string | undefined,
  spawnErrorCode?: string,
): { status: "pass" | "fail" | "outage" | "error"; high?: number; critical?: number; why?: string };
export function runPnpmAudit(): { stdout: string | undefined; errorCode: string | undefined };
export function main(run?: () => { stdout: string | undefined; errorCode?: string }): number;
