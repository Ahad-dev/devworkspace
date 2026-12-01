import { getMyProfile } from "@/features/profile/queries"
import { requestTime } from "@/lib/request-time"
import { getCurrentFocus } from "../queries"
import { FocusHeader } from "./focus-header"

/** Header timer (Plan P17.3): rendered only while a focus period or break runs or is paused. */
export async function FocusHeaderServer() {
  const period = await getCurrentFocus()
  if (!period) return null
  const [profile, renderedAt] = await Promise.all([getMyProfile(), requestTime()])
  return <FocusHeader period={period} settings={profile.focus} renderedAt={renderedAt} />
}
