import { z } from "zod";

/**
 * The opening-hours input, shared by the settings action and its tests. Same rule as the database check:
 * overnight hours are not supported, so a day opens before it closes and closes by 23:59.
 */

/** "HH:MM" or "HH:MM:SS" as "HH:MM:SS", so two times compare as text. */
const clock = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/)
  .transform((v) => (v.length === 5 ? `${v}:00` : v));

export const LATEST_CLOSE = "23:59:00";

export const HoursSchema = z.object({
  hours: z
    .array(
      z
        .object({ weekday: z.number().int().min(0).max(6), opens: clock, closes: clock })
        .refine((h) => h.opens < h.closes && h.closes <= LATEST_CLOSE),
    )
    .max(50),
});
