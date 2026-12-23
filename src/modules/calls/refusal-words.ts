/**
 * Q88: a caller's spoken no to being recorded, in their own words. English only; a bare "no" is left to the tool.
 * A match erases the call's words for good, and a miss keeps a call the caller refused: camera and alarm customers
 * talk about recording all day, so a bare "don't record" counts only as a whole clause or with the caller as its object.
 */
const REFUSALS = [
  // "Don't record." / "please stop recording": starts a clause and ends it.
  /(^|[.,!?;:]|\b(please|just|you|no)\b,?)\s*(don['’]?t|do\s+not|stop)\s+record(ing)?(\s+(this|that|it|anything))?(?=\s*([.,!?;:]|$|please\b))/i,
  // Anywhere when the object is the caller or the call.
  /\b(don['’]?t|do\s+not|stop)\s+record(ing)?\s+(me|us|(this|my|the|our)\s+(call|voice|conversation))\b/i,
  /\b(stop|turn\s+off)\s+the\s+recording(?=\s*([.,!?;:]|$|please\b))/i,
  /(?<!\b(I|we|they|me|us|to)\s)\b(don['’]?t|do\s+not)\s+keep\s+it(?=\s*([.,!?;:]|$|please\b))/i,
  /\b(don['’]?t|do\s+not|didn['’]?t)\s+(consent|agree)\s+(\w+\s+){0,4}?(?<!\b(an?|some|the|old|audio|video|cameras?|system)\s)record(ed|ing)\b(?!\s+(system|quality|wrong))/i,
  /\b(don['’]?t|do\s+not|didn['’]?t)\s+(want|like)\s+(\w+\s+){0,4}?(?<!\b(an?|some|the|old|audio|video|cameras?|system|your(?!\s+recording\s+(me|us|of\s+(me|us|my|our|this))\b)|another)\s)record(ing\b(?!\s+(system|quality|wrong|equipment|gear|studio))|ed\b(?!\s+(system|quality|wrong|messages?|calls?)))/i,
  /\b(don['’]?t|do\s+not)\s+want\s+(you|anyone|anybody)\s+(guys\s+)?to\s+(record|keep|save)(\s+(me|us|it|this|that|(this|my|the|our)\s+(call|voice|conversation)))?(?=\s*([.,!?;:]|$|please\b))/i,
  /\b(not\s+(ok|okay|comfortable|happy|fine)\s+with\s+being|refuse\s+to\s+be)\s+recorded\b/i,
  // The object is the call itself, and the clause ends there: anything more ("by the doorbell", "twice") is another subject.
  /\bnot\s+(ok|okay|comfortable|happy|fine)\s+with\s+(this|(this|the|my|our)\s+(call|conversation))\s+being\s+recorded\b(?=\s*([.,!?;:]|$|(please|today|right\s+now|at\s+all|but|so\s+please|thank|thanks|sorry)\b))/i,
  /\b(rather|prefer)\s+(you\s+)?(not|didn['’]?t|don['’]?t)\s+(to\s+)?(be\s+)?record(ed|ing)?\b/i,
  /\b(can|could|would|will)\s+you\s+(please\s+)?not\s+record\b/i,
  /\b(don['’]?t|do\s+not)\s+(want\s+you\s+to\s+)?(keep|save|store)\s+(the|this|that|my|a|any)\s+(recording|transcript)\b/i,
  /\b(delete|erase)\s+(the|this|that|my)\s+recording\b/i,
  /^\s*(please,?\s+)?no\s+recording\b/i,
];

export function refusesRecording(callerText: string): boolean {
  return REFUSALS.some((r) => r.test(callerText));
}

export type RefusalSource = "tool" | "words";

/** Q88: what in a call event says the caller refused the recording: the listed tool call, else their words. */
export function refusalSource(ev: { declineToolCalled: boolean; turns: ReadonlyArray<{ speaker: string; text: string }>; unread: ReadonlyArray<{ speaker: string; text: string }> }): RefusalSource | null {
  if (ev.declineToolCalled) return "tool";
  return [...ev.turns, ...ev.unread].some((t) => t.speaker === "caller" && refusesRecording(t.text)) ? "words" : null;
}
