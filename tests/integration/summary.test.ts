import { afterAll, beforeAll, describe, expect, it } from "vitest"

import { startOfDayInZone } from "@/features/claude/utils"
import { addDays } from "@/features/dashboard/utils"
import { toZonedDateInput } from "@/lib/timezones"
import { adminClient, createTestUser, deleteTestUser, type TestUser } from "../support/supabase"

/**
 * Work summary (Plan P18.1, P18.5) against the real database, as throwaway users: the saved-summary
 * table's rules (owner only, text-only edits, period limits, cascade) and the local-day window the
 * summary and the board's Done filter read tasks with.
 */
type Untyped = {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from: (t: string) => any
}
const db = (u: TestUser) => u.client as unknown as Untyped
const admin = () => adminClient() as unknown as Untyped

describe("work summaries", () => {
  let a: TestUser
  let b: TestUser
  let projectId = ""

  beforeAll(async () => {
    a = await createTestUser("summary-a")
    b = await createTestUser("summary-b")
    const p = await db(a)
      .from("projects")
      .insert({ name: "Portal", project_type: "client" })
      .select("id")
      .single()
    projectId = p.data.id
  })

  afterAll(async () => {
    await Promise.allSettled([a && deleteTestUser(a.id), b && deleteTestUser(b.id)])
  })

  const summary = (over: Record<string, unknown> = {}) => ({
    project_id: projectId,
    period_from: "2026-12-01",
    period_to: "2026-12-01",
    body: "Portal: work on Tue 1 Dec\n\nFixed\n- The login button works again",
    ...over,
  })

  it("keeps summaries to their owner; only the text can change", async () => {
    const mine = await db(a).from("work_summaries").insert(summary()).select("id").single()
    expect(mine.error).toBeNull()
    const all = await db(a)
      .from("work_summaries")
      .insert(summary({ project_id: null, body: "Work summary: Tue 1 Dec" }))
      .select("id, project_id")
      .single()
    expect(all.data.project_id).toBeNull()

    expect((await db(b).from("work_summaries").select("id")).data).toEqual([])
    // B can't file a summary under A's project.
    expect((await db(b).from("work_summaries").insert(summary())).error).not.toBeNull()
    // A edits the text, nothing else.
    expect(
      (await db(a).from("work_summaries").update({ body: "Edited" }).eq("id", mine.data.id)).error,
    ).toBeNull()
    expect(
      (
        await db(a)
          .from("work_summaries")
          .update({ period_to: "2026-12-02" })
          .eq("id", mine.data.id)
      ).error?.code,
    ).toBe("42501")
    expect(
      (
        await db(a)
          .from("work_summaries")
          .insert({ ...summary(), owner_id: b.id })
      ).error?.code,
    ).toBe("42501")
  })

  it("refuses reversed or too-long periods and empty text", async () => {
    const bad = [
      summary({ period_from: "2026-12-02", period_to: "2026-12-01" }),
      summary({ period_from: "2026-10-01", period_to: "2026-12-01" }),
      summary({ body: "   " }),
    ]
    for (const row of bad) {
      expect((await db(a).from("work_summaries").insert(row)).error?.code).toBe("23514")
    }
    // 31 days is fine.
    expect(
      (
        await db(a)
          .from("work_summaries")
          .insert(summary({ period_from: "2026-11-01", period_to: "2026-12-01" }))
      ).error,
    ).toBeNull()
  })

  it("goes with its project", async () => {
    const p = await db(a)
      .from("projects")
      .insert({ name: "Short-lived", project_type: "client" })
      .select("id")
      .single()
    const s = await db(a)
      .from("work_summaries")
      .insert(summary({ project_id: p.data.id }))
      .select("id")
      .single()
    expect((await db(a).from("projects").delete().eq("id", p.data.id)).error).toBeNull()
    expect((await admin().from("work_summaries").select("id").eq("id", s.data.id)).data).toEqual([])
  })

  it("finds tasks finished today by local day, not yesterday's", async () => {
    const tz = "Asia/Karachi"
    const insert = async (title: string) =>
      (
        await db(a)
          .from("tasks")
          .insert({ project_id: projectId, title, status: "done" })
          .select("id")
          .single()
      ).data.id as string
    await insert("Finished today")
    const old = await insert("Finished yesterday")
    await admin()
      .from("tasks")
      .update({ completed_at: new Date(Date.now() - 86_400_000).toISOString() })
      .eq("id", old)

    const today = toZonedDateInput(new Date().toISOString(), tz)
    const { data } = await db(a)
      .from("tasks")
      .select("title")
      .gte("completed_at", startOfDayInZone(today, tz))
      .lt("completed_at", startOfDayInZone(addDays(today, 1), tz))
    expect(data.map((t: { title: string }) => t.title)).toEqual(["Finished today"])
    // And B sees none of A's work.
    expect((await db(b).from("tasks").select("id").not("completed_at", "is", null)).data).toEqual(
      [],
    )
  })
})
