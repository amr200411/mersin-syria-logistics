import { jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/guards";
import { toPublicSessionInfo } from "@/lib/auth/session";

export async function GET() {
  try {
    const ctx = await requireAuth({ allowUnverifiedMfa: true });
    return jsonNoStore({
      ok: true,
      ...toPublicSessionInfo(ctx),
    });
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}
