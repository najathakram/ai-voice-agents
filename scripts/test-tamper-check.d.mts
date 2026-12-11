export const TAMPER_MODE: "dark" | "enforced";
export function isTestFile(p: string): boolean;
export function parseTrailers(text: string): string[];
export interface TamperHit {
  kind: string;
  file: string;
  line: number;
  before: string;
  after: string;
  reason?: string;
}
export function scanDiff(
  diff: string,
  opts?: { trailers?: string[] },
): { hits: TamperHit[]; allowed: TamperHit[] };
export function formatHit(h: TamperHit, gha: boolean): string;
export function main(argv: string[]): number;
