/** Time zones offered on the Business screen: the ones a North American trade business uses. The database accepts any valid zone. */
export const TIMEZONE_CHOICES: readonly { value: string; label: string }[] = [
  { value: "America/New_York", label: "Eastern Time (New York)" },
  { value: "America/Chicago", label: "Central Time (Chicago)" },
  { value: "America/Denver", label: "Mountain Time (Denver)" },
  { value: "America/Phoenix", label: "Mountain Time, no daylight saving (Phoenix)" },
  { value: "America/Los_Angeles", label: "Pacific Time (Los Angeles)" },
  { value: "America/Anchorage", label: "Alaska Time (Anchorage)" },
  { value: "Pacific/Honolulu", label: "Hawaii Time (Honolulu)" },
  { value: "America/Halifax", label: "Atlantic Time (Halifax)" },
  { value: "America/Toronto", label: "Eastern Time (Toronto)" },
  { value: "America/Winnipeg", label: "Central Time (Winnipeg)" },
  { value: "America/Edmonton", label: "Mountain Time (Edmonton)" },
  { value: "America/Vancouver", label: "Pacific Time (Vancouver)" },
];

/** The list with the saved zone added when it is not one of the usual choices, so the box never shows a wrong zone. */
export function timezoneOptions(current: string): { value: string; label: string }[] {
  const known = TIMEZONE_CHOICES.some((t) => t.value === current);
  return known ? [...TIMEZONE_CHOICES] : [{ value: current, label: current }, ...TIMEZONE_CHOICES];
}
