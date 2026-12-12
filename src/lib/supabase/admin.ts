import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicEnv } from "./env";

function assertServerRuntime(): void {
  if (typeof window !== "undefined") {
    throw new Error(
      "Supabase admin client cannot be instantiated or used in a browser runtime.",
    );
  }
}

function resolveServerSecretKey(): string | null {
  assertServerRuntime();
  const secretKey =
    process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  return secretKey && secretKey.trim().length > 0 ? secretKey.trim() : null;
}

/**
 * Returns true if a server-only Supabase secret/service-role key is configured.
 */
export function hasSupabaseAdminCredentials(): boolean {
  return resolveServerSecretKey() !== null;
}

/**
 * Creates a non-persistent server-only Supabase Admin client using `SUPABASE_SECRET_KEY`
 * or `SUPABASE_SERVICE_ROLE_KEY`. Never import this file from Client Components.
 */
export function createAdminClient(): SupabaseClient {
  assertServerRuntime();
  const secretKey = resolveServerSecretKey();

  if (!secretKey) {
    throw new Error(
      "Missing server-only Supabase admin credential (SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY).",
    );
  }

  const { url } = getSupabasePublicEnv();

  return createClient(url, secretKey, {
    auth: {
      autoRefreshToken: false,
      persistSession: false,
      detectSessionInUrl: false,
    },
  });
}
