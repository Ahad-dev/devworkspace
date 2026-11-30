import { z } from "zod"

import { optionalText } from "@/features/projects/schemas"
import { PRIORITIES } from "@/lib/constants/domain"
import { dueDate, taskTitle } from "../schemas"

/** "Merge tasks" (Plan P14.2; docs/SECURITY.md §9). */

export const MAX_MERGE = 10
/** Total text sent to Claude for one merge. */
export const MAX_MERGE_CHARS = 60_000

const distinct = (ids: string[]) => new Set(ids).size === ids.length

export const mergeIdsSchema = z
  .array(z.uuid())
  .min(2, "Choose at least two tasks to merge")
  .max(MAX_MERGE, `Merge at most ${MAX_MERGE} tasks at once`)
  .refine(distinct, "Each task can be chosen once")

/** What Claude returns (structured output); limits are applied afterwards. */
export const mergeOutputSchema = z.object({
  title: z
    .string()
    .describe("Short imperative heading for the combined work, at most 80 characters"),
  summary: z.string().describe("One to three plain sentences on what the combined task is about"),
  checklist: z
    .array(
      z.object({
        text: z.string(),
        done: z.boolean().describe("True only if the item is ticked in its source task"),
      }),
    )
    .describe("Every concrete requirement from all tasks, duplicates merged"),
  next_action: z.string().nullable().describe("The first concrete step, or null"),
})

export type MergeOutput = z.infer<typeof mergeOutputSchema>

/** The merged task as the preview shows and edits it. */
export type MergeDraft = {
  title: string
  description: string
  priority: (typeof PRIORITIES)[number]
  due_date: string
  next_action: string
}

/** Saving: the main task, the others, and the merged text under the usual task rules. */
export const mergeInputSchema = z
  .object({
    mainId: z.uuid("Choose the main task"),
    otherIds: z
      .array(z.uuid())
      .min(1, "Choose at least one other task")
      .max(MAX_MERGE - 1, `Merge at most ${MAX_MERGE} tasks at once`)
      .refine(distinct, "Each task can be chosen once"),
    title: taskTitle,
    description: optionalText(50000),
    priority: z.enum(PRIORITIES, "Choose a priority"),
    due_date: dueDate,
    next_action: optionalText(1000),
  })
  .strict()
  .refine((v) => !v.otherIds.includes(v.mainId), {
    path: ["otherIds"],
    message: "The main task can't also be merged into itself",
  })

export type MergeInput = z.input<typeof mergeInputSchema>
