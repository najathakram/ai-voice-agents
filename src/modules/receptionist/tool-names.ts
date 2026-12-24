/**
 * Phonic tool names are unique per ORGANISATION and a tool carries one business's secret in its headers, so every tool
 * belongs to one agent: its provider name is `<tool>_<first 12 hex characters of our agent id>`. Our routes, tool_calls rows
 * and the ToolName type keep the plain names. This file is the one place the mapping lives (P51).
 */
import type { ToolName } from "./types";

const suffixOf = (agentId: string): string => agentId.replace(/-/g, "").slice(0, 12).toLowerCase();

export const providerToolName = (tool: ToolName | string, agentId: string): string => `${tool}_${suffixOf(agentId)}`;

/** Every mention of a tool in our own fixed prompt text ("the knowledge tool", "call book_visit"), moved to the provider name. */
export function providerPrompt(text: string, agentId: string): string {
  return text
    .replace(/\b(knowledge|pricing|lead|callback|emergency) tool\b/g, (_m, n: string) => `${providerToolName(n, agentId)} tool`)
    .replace(/\b(check_availability|book_visit|decline_recording|text_consent|transfer_to_team)\b/g, (_m, n: string) => providerToolName(n, agentId));
}

/** One tool for one agent: the provider name, and the tool names its descriptions mention. The URL keeps the plain route. */
export function providerTool<T extends { name: string }>(tool: T, agentId: string): Omit<T, "name"> & { name: string } {
  const walk = (v: unknown): unknown =>
    typeof v === "string" ? providerPrompt(v, agentId) : Array.isArray(v) ? v.map(walk) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, k === "endpoint_url" ? x : walk(x)])) : v;
  return { ...(walk(tool) as Omit<T, "name">), name: providerToolName(tool.name, agentId) };
}

/** The agent's tool list and the tools, with provider names. The prompt is renamed while it is built (compile's `renameTools`), so the business's own words are never touched. */
export function toProviderConfig<A extends { tools: string[] }, T extends { name: string }>(
  agent: A,
  tools: readonly T[],
  agentId: string,
): { agent: A; tools: (Omit<T, "name"> & { name: string })[] } {
  return { agent: { ...agent, tools: agent.tools.map((n) => providerToolName(n, agentId)) }, tools: tools.map((t) => providerTool(t, agentId)) };
}
