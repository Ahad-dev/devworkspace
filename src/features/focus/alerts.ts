/**
 * Focus timer alerts (Plan P17.3), browser only: a short chime made with Web Audio (no audio file,
 * so nothing for the CSP to allow), a desktop notification through the service worker (falling back
 * to the page's Notification API), and a cross-tab channel so only one tab alerts.
 */

let audio: AudioContext | null = null

/** Call from a click (Start, Resume): browsers only allow sound after the person interacted. */
export function unlockChime() {
  try {
    audio ??= new AudioContext()
    if (audio.state === "suspended") void audio.resume()
  } catch {
    audio = null
  }
}

/** Two soft tones: rising when focus ends (break time), falling when a break ends. */
export function playChime(direction: "up" | "down") {
  try {
    audio ??= new AudioContext()
    const ctx = audio
    if (ctx.state === "suspended") void ctx.resume()
    const tones = direction === "up" ? [660, 880] : [880, 660]
    const t0 = ctx.currentTime + 0.02
    tones.forEach((frequency, i) => {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = "sine"
      osc.frequency.value = frequency
      const start = t0 + i * 0.22
      gain.gain.setValueAtTime(0.0001, start)
      gain.gain.exponentialRampToValueAtTime(0.2, start + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.7)
      osc.connect(gain).connect(ctx.destination)
      osc.start(start)
      osc.stop(start + 0.75)
    })
    return true
  } catch {
    return false
  }
}

export function notificationsSupported() {
  return typeof window !== "undefined" && "Notification" in window
}

/** Asks once (from a click); returns the current permission. */
export async function ensureNotificationPermission(): Promise<
  NotificationPermission | "unsupported"
> {
  if (!notificationsSupported()) return "unsupported"
  if (Notification.permission === "default") {
    try {
      return await Notification.requestPermission()
    } catch {
      return Notification.permission
    }
  }
  return Notification.permission
}

export async function showFocusNotification(title: string, body: string) {
  if (!notificationsSupported() || Notification.permission !== "granted") return false
  const options: NotificationOptions = {
    body,
    tag: "dw-focus",
    icon: "/icons/icon-192.png",
    data: { path: "/focus" },
  }
  try {
    const registration = await navigator.serviceWorker?.getRegistration()
    if (registration) {
      await registration.showNotification(title, options)
      return true
    }
  } catch {
    // Fall through to the page's own notification.
  }
  try {
    const n = new Notification(title, options)
    n.onclick = () => {
      window.focus()
      n.close()
    }
    return true
  } catch {
    return false
  }
}

/* Cross-tab: tell other tabs the timer changed, so they refresh. ------------ */

const CHANNEL = "dw-focus"

export type FocusMessage = { type: "changed" } | { type: "draft"; periodId: string; notes: string }

export function postFocusMessage(message: FocusMessage) {
  try {
    const channel = new BroadcastChannel(CHANNEL)
    channel.postMessage(message)
    channel.close()
  } catch {
    // Old browsers: each tab still refreshes on focus.
  }
}

export function onFocusMessage(listener: (message: FocusMessage) => void) {
  let channel: BroadcastChannel | null = null
  try {
    channel = new BroadcastChannel(CHANNEL)
    channel.onmessage = (e: MessageEvent<FocusMessage>) => listener(e.data)
  } catch {
    channel = null
  }
  return () => channel?.close()
}
