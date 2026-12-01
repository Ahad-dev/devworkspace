"use client"

import * as React from "react"
import { useRouter } from "next/navigation"

import { createClient } from "@/lib/supabase/client"
import { createRefresher } from "../live"

/** If the Realtime channel fails, refresh this often (while visible) until it is back. */
const FALLBACK_POLL_MS = 30_000

let topicCount = 0

/**
 * Keeps a Claude Code tracking page live (Plan P16.2). Subscribes to the signed-in owner's
 * claude_sessions changes (Realtime checks RLS on every message) and refreshes the server-rendered
 * page when one arrives. With `everyMs`, it also refreshes on that interval while the tab is
 * visible (the Time page, whose totals grow with the clock). Renders nothing.
 */
export function LiveRefresh({ userId, everyMs }: { userId: string; everyMs?: number }) {
  const router = useRouter()

  React.useEffect(() => {
    const isVisible = () => document.visibilityState === "visible"
    const refresher = createRefresher({ refresh: () => router.refresh(), isVisible })
    const supabase = createClient()
    let channel: ReturnType<typeof supabase.channel> | null = null
    let poll: ReturnType<typeof setInterval> | null = null
    let subscribedBefore = false
    let disposed = false

    const startPolling = () => {
      poll ??= setInterval(() => {
        if (isVisible()) refresher.change()
      }, FALLBACK_POLL_MS)
    }
    const stopPolling = () => {
      if (poll) clearInterval(poll)
      poll = null
    }

    void (async () => {
      // Join with the signed-in session, so Realtime's RLS check sees the owner.
      await supabase.realtime.setAuth()
      if (disposed) return
      channel = supabase
        .channel(`claude-sessions:${userId}:${++topicCount}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "claude_sessions",
            filter: `owner_id=eq.${userId}`,
          },
          () => refresher.change(),
        )
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            stopPolling()
            // Back after a drop: catch up on anything that changed meanwhile.
            if (subscribedBefore) refresher.change()
            subscribedBefore = true
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            startPolling()
          }
        })
    })().catch(startPolling)

    const onVisible = () => refresher.visible()
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("focus", onVisible)
    const tick = everyMs
      ? setInterval(() => {
          if (isVisible()) router.refresh()
        }, everyMs)
      : null

    return () => {
      disposed = true
      refresher.dispose()
      stopPolling()
      if (tick) clearInterval(tick)
      document.removeEventListener("visibilitychange", onVisible)
      window.removeEventListener("focus", onVisible)
      if (channel) void supabase.removeChannel(channel)
    }
  }, [router, userId, everyMs])

  return null
}
