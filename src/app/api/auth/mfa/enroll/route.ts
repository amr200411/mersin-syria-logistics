import type { NextRequest } from "next/server";
import { jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import { enrollTotpFactor } from "@/lib/auth/mfa";
import { parseEnrollMfaPayload } from "@/lib/auth/validation";

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const ctx = await requireAuth({ allowUnverifiedMfa: true });
    const body = await readJsonBody(request, { optional: true });
    const { friendlyName } = parseEnrollMfaPayload(body);

    const factor = await enrollTotpFactor(ctx, friendlyName);

    return jsonNoStore({
      ok: true,
      factor,
    });
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}
