import type { NextRequest } from "next/server";
import { createAdminClient, hasSupabaseAdminCredentials } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import {
  assertSameOrigin,
  extractClientIp,
  readJsonBody,
  setActivityCookie,
} from "@/lib/auth/http";
import { enforceRateLimit } from "@/lib/auth/rate-limit";
import {
  authenticateWithPassword,
  toPublicSessionInfo,
} from "@/lib/auth/session";
import { parseLoginPayload } from "@/lib/auth/validation";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    await enforceRateLimit({
      scope: "login",
      identifier: extractClientIp(request),
    });

    const body = await readJsonBody(request);
    const credentials = parseLoginPayload(body);

    const supabase = await createClient();
    const adminClient = hasSupabaseAdminCredentials()
      ? createAdminClient()
      : null;

    const ctx = await authenticateWithPassword(
      supabase,
      adminClient,
      credentials,
    );

    const response = jsonNoStore({
      ok: true,
      ...toPublicSessionInfo(ctx),
    });

    try {
      setActivityCookie(response, ctx.userId);
    } catch (cookieErr) {
      await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
      throw cookieErr;
    }

    return response;
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}
