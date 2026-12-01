import "server-only"

import { cache } from "react"

import { requireUser } from "@/lib/auth/session"
import { createClient } from "@/lib/supabase/server"
import { parseFocusPreference, type FocusSettings } from "@/features/focus/utils"
import { parseTaskViewPreference, type TaskViewDefaults } from "@/features/tasks/utils"

export type MyProfile = {
  id: string
  email: string | null
  displayName: string | null
  timezone: string
  /** Default task layout and sort (Spec §6.11). */
  taskView: TaskViewDefaults
  /** Focus timer settings (Plan P17.2). */
  focus: FocusSettings
}

/** The signed-in user's profile. RLS limits the row to auth.uid(); the eq() is for the planner. */
export const getMyProfile = cache(async (): Promise<MyProfile> => {
  const user = await requireUser()
  const supabase = await createClient()
  const { data, error } = await supabase
    .from("profiles")
    .select("id, display_name, timezone, preferences")
    .eq("id", user.id)
    .maybeSingle()

  if (error) throw new Error("Couldn't load your profile")

  return {
    id: user.id,
    email: user.email,
    displayName: data?.display_name ?? null,
    timezone: data?.timezone ?? "UTC",
    taskView: parseTaskViewPreference(data?.preferences),
    focus: parseFocusPreference(data?.preferences),
  }
})
