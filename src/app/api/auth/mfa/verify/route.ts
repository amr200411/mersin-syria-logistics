import type { NextRequest } from "next/server";
import { jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/guards";
import {
  assertSameOrigin,
  extractClientIp,
  readJsonBody,
  setActivityCookie,
} from "@/lib/auth/http";
import { verifyTotpChallenge } from "@/lib/auth/mfa";
import { enforceRateLimit } from "@/lib/auth/rate-limit";
import { parseVerifyMfaPayload } from "@/lib/auth/validation";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const ctx = await requireAuth({ allowUnverifiedMfa: true });
    await enforceRateLimit({
      scope: "mfa_verify",
      identifier: `${ctx.userId}:${extractClientIp(request)}`,
    });

    const body = await readJsonBody(request);
    const input = parseVerifyMfaPayload(body);

    const result = await verifyTotpChallenge(ctx, input);

    const response = jsonNoStore({
      ok: true,
      ...result,
    });
    setActivityCookie(response, ctx.userId);
    return response;
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}
