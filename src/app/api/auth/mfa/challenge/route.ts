import type { NextRequest } from "next/server";
import { jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/guards";
import {
  assertSameOrigin,
  extractClientIp,
  readJsonBody,
} from "@/lib/auth/http";
import { createTotpChallenge } from "@/lib/auth/mfa";
import { enforceRateLimit } from "@/lib/auth/rate-limit";
import { parseChallengeMfaPayload } from "@/lib/auth/validation";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const ctx = await requireAuth({ allowUnverifiedMfa: true });
    await enforceRateLimit({
      scope: "mfa_challenge",
      identifier: `${ctx.userId}:${extractClientIp(request)}`,
    });

    const body = await readJsonBody(request, { optional: true });
    const { factorId } = parseChallengeMfaPayload(body);

    const challenge = await createTotpChallenge(ctx, factorId);

    return jsonNoStore({
      ok: true,
      challenge,
    });
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}
