"use server"

import { revalidatePath } from "next/cache"
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod"
import { z } from "zod"

import { getMyProfile } from "@/features/profile/queries"
import { DRAFT_MODEL } from "@/features/tasks/paste/prompt"
import { getAnthropic } from "@/lib/ai/anthropic"
import { claudeFailure } from "@/lib/ai/errors"
import { requireUser } from "@/lib/auth/session"
import { secretMessage } from "@/lib/security/secret-guard"
import { createClient } from "@/lib/supabase/server"
import { toZonedDateInput } from "@/lib/timezones"
import { buildSummaryMessage, factCount, factsText, MAX_FACT_CHARS, MAX_FACTS } from "./describe"
import { SUMMARY_SYSTEM_PROMPT, summaryOutputSchema } from "./prompt"
import { getWorkFacts } from "./queries"
import { dayCount, formatSummary, MAX_PERIOD_DAYS, periodLabel } from "./utils"

/**
 * Work summary actions (Plan P18.2; docs/SECURITY.md §9). Drafting sends the period's facts, after
 * the secret guard, to Claude, only when the owner clicks "Write summary"; nothing is saved. Saving
 * stores the text the owner edited. Neither the facts nor the reply are logged.
 */

const date = z.iso.date("Pick a valid date")

const periodInput = z
  .object({
    projectId: z.uuid().nullable(),
    from: date,
    to: date,
  })
  .refine((v) => v.from <= v.to, "The period ends before it starts")
  .refine(
    (v) => dayCount(v.from, v.to) <= MAX_PERIOD_DAYS,
    `A summary covers at most ${MAX_PERIOD_DAYS} days`,
  )

const firstIssue = (e: z.ZodError) => e.issues[0]?.message ?? "Check the period."

export type DraftSummaryResult = { ok: true; text: string } | { ok: false; error: string }

export async function draftSummary(input: {
  projectId: string | null
  from: string
  to: string
}): Promise<DraftSummaryResult> {
  const parsed = periodInput.safeParse(input)
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) }
  await requireUser()
  const client = getAnthropic()
  if (!client) return { ok: false, error: "Claude isn't set up, so write the summary yourself." }

  const { timezone } = await getMyProfile()
  const { projectId, from, to } = parsed.data
  const today = toZonedDateInput(new Date().toISOString(), timezone)
  if (to > today) return { ok: false, error: "The period can't end in the future." }

  const facts = await getWorkFacts({ projectId, from, to, timeZone: timezone })
  const count = factCount(facts)
  if (count === 0)
    return { ok: false, error: "Nothing was done in this period, so there's nothing to summarise." }
  const text = factsText(facts)
  if (count > MAX_FACTS || text.length > MAX_FACT_CHARS) {
    return {
      ok: false,
      error:
        "There's too much work in this period for one summary. Pick a shorter period or one project.",
    }
  }
  const leak = secretMessage(text)
  if (leak) return { ok: false, error: `Not sent to Claude: ${leak} Edit that task or note first.` }

  const label = periodLabel({ from, to })
  try {
    const response = await client.beta.messages.parse({
      model: DRAFT_MODEL,
      max_tokens: 8000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "low", format: betaZodOutputFormat(summaryOutputSchema) },
      system: SUMMARY_SYSTEM_PROMPT,
      messages: [{ role: "user", content: buildSummaryMessage(facts, label) }],
    })
    if (response.stop_reason === "refusal") {
      return { ok: false, error: "Claude declined to write this summary. Write it yourself." }
    }
    if (response.stop_reason === "max_tokens" || !response.parsed_output) {
      return { ok: false, error: "The reply was cut short. Pick a shorter period or one project." }
    }
    const summary = formatSummary(response.parsed_output.sections, label)
    if (!summary)
      return { ok: false, error: "Claude found nothing to tell the client. Write it yourself." }
    return { ok: true, text: summary }
  } catch (error) {
    return { ok: false, error: claudeFailure(error, "work-summary") }
  }
}

export type SummaryResult = { ok: true } | { ok: false; error: string }

const saveInput = z.object({
  projectId: z.uuid().nullable(),
  from: date,
  to: date,
  body: z
    .string()
    .trim()
    .min(1, "Write the summary first")
    .max(20_000, "Keep the summary under 20,000 characters"),
})

export async function saveSummary(input: {
  projectId: string | null
  from: string
  to: string
  body: string
}): Promise<SummaryResult> {
  const parsed = saveInput.safeParse(input)
  if (!parsed.success) return { ok: false, error: firstIssue(parsed.error) }
  const period = periodInput.safeParse(parsed.data)
  if (!period.success) return { ok: false, error: firstIssue(period.error) }
  const leak = secretMessage(parsed.data.body)
  if (leak) return { ok: false, error: leak }
  await requireUser()
  const supabase = await createClient()
  const { error } = await supabase.from("work_summaries").insert({
    project_id: parsed.data.projectId,
    period_from: parsed.data.from,
    period_to: parsed.data.to,
    body: parsed.data.body,
  })
  if (error) return { ok: false, error: "Couldn't save the summary. Try again." }
  revalidatePath("/summary")
  return { ok: true }
}

export async function deleteSummary(input: { id: string }): Promise<SummaryResult> {
  if (!z.uuid().safeParse(input.id).success) return { ok: false, error: "Unknown summary." }
  await requireUser()
  const supabase = await createClient()
  const { error } = await supabase.from("work_summaries").delete().eq("id", input.id)
  if (error) return { ok: false, error: "Couldn't delete it. Try again." }
  revalidatePath("/summary")
  return { ok: true }
}
