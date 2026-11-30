import "server-only"

import Anthropic from "@anthropic-ai/sdk"

/**
 * Claude API client for "Paste from client" (Plan P13.1; docs/SECURITY.md §9). ANTHROPIC_API_KEY is a
 * server-only variable (never NEXT_PUBLIC_); without it the feature is shown as not set up. The key is
 * read explicitly so the SDK never falls back to other credentials on the machine. ANTHROPIC_BASE_URL is
 * honoured by the SDK, which is how e2e points it at a local fake (never the real API in tests).
 */
export function getAnthropic(): Anthropic | null {
  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return null
  return new Anthropic({ apiKey, timeout: 60_000, maxRetries: 1 })
}

export function aiDraftingAvailable() {
  return Boolean(process.env.ANTHROPIC_API_KEY)
}
