import type { NextRequest } from "next/server"

import { updateSession } from "@/lib/supabase/proxy"

export async function proxy(request: NextRequest) {
  return updateSession(request)
}

export const config = {
  matcher: [
    // Everything except Next internals and static files. The PWA files (Plan P9.1, P9.2) are public
    // and hold no user data: the manifest is fetched without cookies, and the service worker and
    // the offline page must load even when the session has ended. The Claude Code tracking endpoint
    // (Plan P15.2) carries its own bearer token, not cookies, and the hook script holds no secrets,
    // so neither needs a session.
    "/((?!_next/static|_next/image|favicon.ico|sw\\.js$|manifest\\.webmanifest$|offline$|api/claude/|claude/devworkspace-hook\\.mjs$|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
}
