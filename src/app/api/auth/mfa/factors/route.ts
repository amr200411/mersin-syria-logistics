import { jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/guards";

export async function GET() {
  try {
    const ctx = await requireAuth({ allowUnverifiedMfa: true });
    return jsonNoStore({
      ok: true,
      aal: ctx.aal,
      nextLevel: ctx.nextLevel,
      mfaRequired: ctx.mfaRequired,
      mfaSatisfied: ctx.mfaSatisfied,
      mfaStatus: ctx.mfaStatus,
      factors: ctx.totpFactors,
    });
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}
