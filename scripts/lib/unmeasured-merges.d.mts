export type GitResult = { status: number | null; stdout: string };
export function runGit(root: string, args: string[]): GitResult;
export function unmeasuredMerges(root: string, file?: string, git?: (root: string, args: string[]) => GitResult): string[];
