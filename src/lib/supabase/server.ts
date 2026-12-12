import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { getSupabaseCookieOptions } from "./cookies";
import { getSupabasePublicEnv } from "./env";

/**
 * Creates a per-request Supabase client for Server Components, Server Actions,
 * and Route Handlers using Next.js 16 async `cookies()` with hardened cookie flags.
 */
export async function createClient() {
  const cookieStore = await cookies();
  const { url, publishableKey } = getSupabasePublicEnv();
  const cookieOptions = getSupabaseCookieOptions();

  return createServerClient(url, publishableKey, {
    cookieOptions,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          cookiesToSet.forEach(({ name, value, options }) =>
            cookieStore.set(name, value, {
              ...options,
              ...cookieOptions,
            }),
          );
        } catch {
          // Called from a Server Component where mutating cookies is disallowed;
          // `src/proxy.ts` handles refreshing auth session cookies.
        }
      },
    },
  });
}
