import { z } from "zod"

import { FOCUS_LIMITS } from "./utils"

/** Focus timer inputs (Plan P17.2). Text the owner types is also run through the secret guard. */

const minutes = (key: keyof typeof FOCUS_LIMITS, label: string) => {
  const [min, max] = FOCUS_LIMITS[key]
  return z.coerce
    .number(`Enter ${label}`)
    .int(`${label[0]!.toUpperCase()}${label.slice(1)} must be a whole number`)
    .min(min, `At least ${min}`)
    .max(max, `At most ${max}`)
}

export const focusSettingsSchema = z.object({
  focusMinutes: minutes("focusMinutes", "the focus length"),
  shortBreakMinutes: minutes("shortBreakMinutes", "the short break"),
  longBreakMinutes: minutes("longBreakMinutes", "the long break"),
  longBreakEvery: minutes("longBreakEvery", "how often a long break comes"),
  dailyGoal: minutes("dailyGoal", "a daily goal"),
  autoStartBreaks: z.boolean(),
  autoStartFocus: z.boolean(),
  sound: z.boolean(),
  notifications: z.boolean(),
  tabTitle: z.boolean(),
  claudeNotes: z.boolean(),
})
export type FocusSettingsInput = z.input<typeof focusSettingsSchema>

export const intentionSchema = z
  .string()
  .trim()
  .max(300, "Keep it under 300 characters")
  .transform((v) => (v === "" ? null : v))

export const notesSchema = z
  .string()
  .trim()
  .max(2000, "Keep the notes under 2,000 characters")
  .transform((v) => (v === "" ? null : v))

export const startFocusSchema = z.object({
  kind: z.enum(["focus", "short_break", "long_break"]),
  taskId: z.uuid().nullish(),
  intention: intentionSchema.nullish(),
})

/** What Claude returns for the notes (structured output). */
export const focusNotesOutputSchema = z.object({
  notes: z
    .string()
    .describe(
      "One to four short lines starting with '- ', on what got done in the focus period, at most 600 characters",
    ),
})
