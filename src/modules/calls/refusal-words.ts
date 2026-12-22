/** Q88: a caller's spoken no to being recorded, in their own words. English only; a bare "no" is left to the tool. */
const REFUSALS = [
  /(?<!\b(camera|cameras|it|they|system|dvr|doorbell|recorder|won['’]?t|doesn['’]?t)\s)\b(don['’]?t|do\s+not|stop)\s+record(ing)?\b(?=\s*([.,!?]|$|(me|us|this|please|anything)\b|(my|the|our)\s+(call|voice|conversation)\b))/i,
  /\b(don['’]?t|do\s+not|didn['’]?t)\s+(want|like|consent|agree)\s+(\w+\s+){0,3}?record(ed|ing)\b/i,
  /\b(rather|prefer)\s+(you\s+)?(not|didn['’]?t|don['’]?t)\s+(to\s+)?(be\s+)?record(ed|ing)?\b/i,
  /\b(can|could|would|will)\s+you\s+(please\s+)?not\s+record\b/i,
  /\b(don['’]?t|do\s+not)\s+(want\s+you\s+to\s+)?(keep|save|store)\s+(the|this|that|my|a|any)\s+(recording|transcript)\b/i,
  /\b(delete|erase)\s+(the|this|that|my)\s+recording\b/i,
  /^\s*(please,?\s+)?no\s+recording\b/i,
];

export function refusesRecording(callerText: string): boolean {
  return REFUSALS.some((r) => r.test(callerText));
}
