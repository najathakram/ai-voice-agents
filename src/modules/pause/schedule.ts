import { dayLabel, nextDay } from "./present";

/** Pure checks for the schedule form. The database repeats every rule: this only saves a round trip. */

export const MAX_SPAN_DAYS = 60;
export const MAX_AHEAD_DAYS = 365;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function dayNumber(day: string): number {
  const [y, m, d] = day.split("-").map(Number);
  return Math.round(Date.UTC(y!, m! - 1, d!) / 86_400_000);
}

export type ScheduleField = "first_day" | "last_day";

/** A day string `n` days after another ("2026-12-11" + 365). */
export function addDays(day: string, n: number): string {
  return new Date((dayNumber(day) + n) * 86_400_000).toISOString().slice(0, 10);
}

/** What is wrong with the two days, in plain words, or null. `today` is today's date in the business's zone. */
export function validateSchedule(firstDay: string, lastDay: string, today: string): { field: ScheduleField | null; message: string } | null {
  if (!DAY.test(firstDay)) return { field: "first_day", message: "Choose the first day." };
  if (!DAY.test(lastDay)) return { field: "last_day", message: "Choose the last day." };
  if (dayNumber(firstDay) < dayNumber(today)) return { field: "first_day", message: "The first day cannot be in the past." };
  if (dayNumber(firstDay) > dayNumber(today) + MAX_AHEAD_DAYS) return { field: "first_day", message: "Choose a first day within the next year." };
  if (dayNumber(lastDay) < dayNumber(firstDay)) return { field: "last_day", message: "The last day cannot be before the first day." };
  if (dayNumber(lastDay) - dayNumber(firstDay) + 1 > MAX_SPAN_DAYS) return { field: "last_day", message: "A pause can last up to 60 days." };
  return null;
}

/**
 * The line shown next to the Schedule button, with the exact local times:
 * "Your receptionist stops answering on Dec 24 at 12:00 am and answers again on Dec 27 at 12:00 am (Eastern Time)."
 * While call routing is not connected the pause is only saved, and the line says so.
 */
export function confirmLine(firstDay: string, lastDay: string, zoneLabel: string, routingActive: boolean): string {
  const line = `Your receptionist stops answering on ${dayLabel(firstDay)} at 12:00 am and answers again on ${dayLabel(nextDay(lastDay))} at 12:00 am (${zoneLabel}).`;
  return routingActive ? line : `${line} It is saved but not active until call routing is connected.`;
}
