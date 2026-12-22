/**
 * Q131: what a business may write as its own recording notice. An allow list, not a list of forbidden words: every
 * sentence must say that the call is (or may be) recorded, or offer the caller a choice, and at least one must say it.
 * Anything else is refused, ordinary or not; the standard sentence is offered instead. English only, like the knowledge.
 * Pure and client safe (agent-screen.ts imports it).
 */

// A reason for recording ("for training", "so we can help"), free words but none that turn the sentence round or make it conditional.
const WHY = String.raw`(?:for|to|so) (?:(?!\b(?:not|cannot|no|never|nothing|nobody|none|zero|if|unless|when|except)\b|n't\b)[a-z' -])+`;
const CALL = String.raw`(?:(?:this|your|our|the) (?:phone )?(?:call|conversation)|(?:all )?(?:our )?calls(?: to us| on this line)?)`;
const RECORDED = String.raw`(?:${CALL}(?: is|'s| are| will be| may be| might be)(?: being)?(?: monitored (?:and|or))? recorded(?: and (?:transcribed|monitored))?|you(?: are|'re| may be| will be)(?: being)? recorded|we(?:'re| are| may| will| may be| will be)? record(?:ing)? (?:(?:this|your|the|all|our|every) )?(?:phone )?(?:calls?|conversations?))`;
const STATEMENT = new RegExp(String.raw`^(?:(?:please (?:note|be aware|be advised)(?: that)?|just so you know),? )?(?:${WHY}, )?${RECORDED}(?: ${WHY})?$`);

const OBJECTS = String.raw`(?:do not|don't|would rather|'d rather|would prefer|'d prefer|prefer|object)\b`;
const CHOICE = [
  // "If you don't want us to keep the recording, just say so."
  new RegExp(String.raw`^if you(?: |(?='))${OBJECTS}[^,]*, (?:(?:please|just) )?(?:say so|say no|tell (?:us|me)|let (?:us|me) know|hang up(?: now)?)(?: and we (?:will not|won't) keep (?:it|the recording))?$`),
  new RegExp(String.raw`^(?:(?:please|just) )?(?:tell us|let us know|say so) if you(?: |(?='))${OBJECTS}[^,]*$`),
  /^you (?:can|may) (?:opt out|say no|ask us (?:not to|to not) (?:keep|save|record) (?:it|this call|the recording))(?: at any time)?$/,
];

export function saysCallIsRecorded(notice: string): boolean {
  const parts = notice
    .toLowerCase()
    .replace(/\u2019/g, "'")
    .replace(/\s+/g, " ")
    // "but" and ", if you" start a part of their own, so what follows is judged by itself.
    .split(/[.!?;]+|,? ?\bbut\b|, (?=if you\b)/)
    .map((p) => p.trim())
    .filter(Boolean);
  return parts.some((p) => STATEMENT.test(p)) && parts.every((p) => STATEMENT.test(p) || CHOICE.some((c) => c.test(p)));
}

/** The second sentence is FIXED_LINES.recording_notice.en (a test holds them equal; fixed-lines.ts needs node:crypto). */
export const RECORDING_NOTICE_REFUSED =
  "Your recording notice must say plainly that the call is recorded, and nothing else except how to say no. Write this instead: \"This call is recorded. If you don't want us to keep the recording, just say so.\"";

export const GREETING_REFUSED = "Leave recording out of your greeting. We tell callers about it right after.";

export interface WordingProblem {
  field: "greeting" | "recordingNotice";
  code: "greeting_recording" | "recording_notice";
  message: string;
}

/** The business's own words that may not be spoken. The greeting comes right before the notice, so it leaves recording to the notice; its own name may say it. */
export function wordingProblems(content: unknown): WordingProblem[] {
  const c = (content ?? {}) as { companyName?: unknown; greeting?: unknown; recordingNotice?: unknown };
  const out: WordingProblem[] = [];
  if (typeof c.greeting === "string") {
    const name = typeof c.companyName === "string" ? c.companyName.toLowerCase() : "";
    const own = name ? c.greeting.toLowerCase().split(name).join(" ") : c.greeting;
    if (/\b(recorded|recording)\b/i.test(own)) out.push({ field: "greeting", code: "greeting_recording", message: GREETING_REFUSED });
  }
  if (typeof c.recordingNotice === "string" && !saysCallIsRecorded(c.recordingNotice)) {
    out.push({ field: "recordingNotice", code: "recording_notice", message: RECORDING_NOTICE_REFUSED });
  }
  return out;
}
