/**
 * When a live page refreshes (Plan P16.2). Changes arrive in bursts (a prompt and a stop seconds apart,
 * several sessions at once), so they are debounced into one refresh. A change while the tab is hidden
 * is remembered and refreshed once when the tab is visible again, instead of re-rendering a page
 * nobody is looking at.
 */
export function createRefresher({
  refresh,
  isVisible,
  debounceMs = 750,
}: {
  refresh: () => void
  isVisible: () => boolean
  debounceMs?: number
}) {
  let timer: ReturnType<typeof setTimeout> | null = null
  let pending = false

  const schedule = () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = null
      refresh()
    }, debounceMs)
  }

  return {
    /** Something changed on the server. */
    change() {
      if (isVisible()) schedule()
      else pending = true
    },
    /** The tab became visible (or the window got focus). */
    visible() {
      if (!pending || !isVisible()) return
      pending = false
      schedule()
    },
    dispose() {
      if (timer) clearTimeout(timer)
      timer = null
      pending = false
    },
  }
}
