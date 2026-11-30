import "server-only"

import Anthropic from "@anthropic-ai/sdk"

/**
 * Friendly text for a failed Claude API call (Plan P13.1, P14.2). Only the status, error type and
 * request id are logged; never the text that was sent or received (docs/SECURITY.md §9).
 */
export function claudeFailure(error: unknown, where: string): string {
  if (error instanceof Anthropic.APIError) {
    console.error(`[${where}] Claude request failed`, {
      status: error.status ?? null,
      type: error.constructor.name,
      requestId: error.requestID ?? null,
    })
  } else {
    console.error(`[${where}] Claude request failed`, {
      type: (error as Error)?.name ?? "unknown",
    })
  }
  if (
    error instanceof Anthropic.AuthenticationError ||
    error instanceof Anthropic.PermissionDeniedError
  ) {
    return "The Claude API key was refused. Check ANTHROPIC_API_KEY on Vercel."
  }
  if (error instanceof Anthropic.RateLimitError) {
    return "Claude is busy, or the monthly spend limit was reached. Try again in a minute."
  }
  if (error instanceof Anthropic.APIConnectionTimeoutError) {
    return "Claude took too long to answer. Try again with less text."
  }
  if (error instanceof Anthropic.APIConnectionError) {
    return "Couldn't reach Claude. Check your connection and try again."
  }
  if (error instanceof Anthropic.InternalServerError) {
    return "Claude is overloaded right now. Try again shortly."
  }
  if (error instanceof Anthropic.BadRequestError) {
    return "Claude couldn't process this. Try less or simpler text."
  }
  return "Claude couldn't do that. Try again."
}
