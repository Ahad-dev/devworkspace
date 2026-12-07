import { z } from "zod"

import { optionalText } from "@/features/projects/schemas"
import { PRIORITIES } from "@/lib/constants/domain"
import { secretMessage } from "@/lib/security/secret-guard"
import { dueDate, taskTitle } from "../schemas"

/** "Paste from client" (Plan P13.1–P13.2; docs/SECURITY.md §9). */

export const MAX_PASTE = 20_000
export const MAX_DRAFTS = 10

/** The pasted message: checked by the secret guard before anything is sent to the model. */
export const pasteText = z
  .string()
  .trim()
  .min(1, "Paste the client's message first")
  .max(MAX_PASTE, `Use at most ${MAX_PASTE.toLocaleString("en")} characters`)
  .superRefine((v, ctx) => {
    const msg = secretMessage(v)
    if (msg) ctx.addIssue({ code: "custom", message: `${msg} Remove it before reading.` })
  })

export const pasteInputSchema = z.object({ text: pasteText }).strict()

/**
 * What the model returns (structured output). Plain types only: the limits (count, lengths, dates)
 * are applied afterwards by `normalizeDrafts`, then again by `createDraftsSchema` on save.
 */
export const draftOutputSchema = z.object({
  project: z
    .string()
    .nullable()
    .describe("Exact name of the listed project the message as a whole is about, or null"),
  tasks: z
    .array(
      z.object({
        title: z.string().describe("Short imperative heading, at most 80 characters"),
        summary: z.string().describe("One or two plain sentences on what the client wants"),
        checklist: z
          .array(z.string())
          .describe("Concrete requirements from the message, one short item each"),
        priority: z.enum(PRIORITIES),
        due_date: z
          .string()
          .nullable()
          .describe("YYYY-MM-DD when the message gives a deadline, else null"),
        next_action: z.string().nullable().describe("First concrete step, or null"),
        project: z
          .string()
          .nullable()
          .describe("Exact name of the listed project this task is about, or null when unclear"),
      }),
    )
    .describe("One task per distinct request, at most 10"),
})

export type DraftOutput = z.infer<typeof draftOutputSchema>

/** A draft as the preview shows and edits it. project_id is "" until a project is chosen. */
export type TaskDraft = {
  project_id: string
  title: string
  description: string
  priority: (typeof PRIORITIES)[number]
  due_date: string
  next_action: string
}

/**
 * Saving: the same rules as any task (lengths, the secret guard), at most ten at once. Each draft
 * names its own project (Plan P19.3).
 */
export const createDraftsSchema = z
  .object({
    tasks: z
      .array(
        z
          .object({
            project_id: z.uuid("Choose a project"),
            title: taskTitle,
            description: optionalText(50000),
            priority: z.enum(PRIORITIES, "Choose a priority"),
            due_date: dueDate,
            next_action: optionalText(1000),
          })
          .strict(),
      )
      .min(1, "Tick at least one task")
      .max(MAX_DRAFTS, `Create at most ${MAX_DRAFTS} tasks at once`),
  })
  .strict()

export type CreateDraftsInput = z.input<typeof createDraftsSchema>
