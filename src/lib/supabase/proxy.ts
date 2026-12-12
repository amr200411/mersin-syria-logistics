import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import {
  ACTIVITY_COOKIE_NAME,
  applyNoStoreHeaders,
  createSignedActivityCookie,
  expireAuthCookiesOnResponse,
  getSupabaseCookieOptions,
  verifySignedActivityCookie,
} from "./cookies";
import { getSupabasePublicEnv } from "./env";

/**
 * Refreshes Supabase auth cookies on incoming requests via Next.js 16 Proxy,
 * enforces hardened cookie options, and validates/refreshes HMAC-signed idle cookies.
 */
export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  const { url, publishableKey } = getSupabasePublicEnv();
  const cookieOptions = getSupabaseCookieOptions();

  const supabase = createServerClient(url, publishableKey, {
    cookieOptions,
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        cookiesToSet.forEach(({ name, value }) =>
          request.cookies.set(name, value),
        );
        supabaseResponse = NextResponse.next({
          request,
        });
        cookiesToSet.forEach(({ name, value, options }) =>
          supabaseResponse.cookies.set(name, value, {
            ...options,
            ...cookieOptions,
          }),
        );
        applyNoStoreHeaders(supabaseResponse.headers, headers);
      },
    },
  });

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const lastActivity = request.cookies.get(ACTIVITY_COOKIE_NAME)?.value;

  if (user) {
    const verification = verifySignedActivityCookie(lastActivity, user.id);

    if (!verification.valid) {
      await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
      expireAuthCookiesOnResponse(
        [
          ...request.cookies.getAll().map((cookie) => cookie.name),
          ACTIVITY_COOKIE_NAME,
        ],
        (name, value, options) =>
          supabaseResponse.cookies.set(name, value, options),
      );
      applyNoStoreHeaders(supabaseResponse.headers);
      return supabaseResponse;
    }

    const refreshedActivity = createSignedActivityCookie(user.id);
    supabaseResponse.cookies.set(ACTIVITY_COOKIE_NAME, refreshedActivity, {
      ...cookieOptions,
    });
    applyNoStoreHeaders(supabaseResponse.headers);
  } else if (lastActivity !== undefined) {
    expireAuthCookiesOnResponse([ACTIVITY_COOKIE_NAME], (name, value, options) =>
      supabaseResponse.cookies.set(name, value, options),
    );
  }

  return supabaseResponse;
}
