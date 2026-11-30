import "server-only"

import { createClient, type SupabaseClient } from "@supabase/supabase-js"

import { env } from "@/lib/env"
import type { Database } from "@/types/database.types"

/**
 * A publishable-key client with no session, for requests that carry their own credential instead of
 * cookies (Plan P15.2: the Claude Code hook's bearer token, checked inside the database by its hash).
 */
export function createAnonClient(): SupabaseClient<Database> {
  return createClient<Database>(
    env.NEXT_PUBLIC_SUPABASE_URL,
    env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    },
  )
}
