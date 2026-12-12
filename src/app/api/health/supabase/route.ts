import { NextResponse } from "next/server";
import { getSupabasePublicEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

const HEALTH_TIMEOUT_MS = 5000;

/**
 * Verifies Supabase Auth configuration endpoint with the publishable key.
 */
async function probeAuthSettings(
  supabaseUrl: string,
  publishableKey: string,
): Promise<boolean> {
  const response = await fetch(`${supabaseUrl}/auth/v1/settings`, {
    method: "GET",
    headers: {
      apikey: publishableKey,
    },
    cache: "no-store",
    signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
  });

  return response.ok;
}

/**
 * Minimal Supabase connection health check:
 * - Instantiates the SSR server client (Next.js 16 async `cookies()`).
 * - Confirms live communication with Supabase Auth (`/auth/v1/settings`)
 *   and PostgREST via the SSR SDK (accepting `PGRST205` before DB tables exist).
 * - Never exposes project URLs, API keys, tokens, or table data.
 */
export async function GET() {
  try {
    const { url, publishableKey } = getSupabasePublicEnv();
    const supabase = await createClient();

    const [sessionResult, authReachable, restProbe] = await Promise.all([
      supabase.auth.getSession(),
      probeAuthSettings(url, publishableKey),
      supabase.from("__supabase_health_probe__").select("*").limit(1),
    ]);

    const restReachable =
      !restProbe.error || restProbe.error.code === "PGRST205";
    const ok = !sessionResult.error && authReachable && restReachable;

    return NextResponse.json(
      {
        ok,
        service: "supabase",
        ssrClientInitialized: true,
        authReachable,
        restReachable,
        hasActiveSession: Boolean(sessionResult.data.session),
        checkedAt: new Date().toISOString(),
      },
      {
        status: ok ? 200 : 503,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        service: "supabase",
        error: "Unable to verify Supabase connection.",
      },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
        },
      },
    );
  }
}
