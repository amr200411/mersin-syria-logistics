import type { NextRequest } from "next/server";
import { jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import { updateOwnPreferredLanguage } from "@/lib/auth/session";
import { parseSelfProfileUpdatePayload } from "@/lib/auth/validation";

export async function PATCH(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const ctx = await requireAuth({ allowUnverifiedMfa: true });
    const body = await readJsonBody(request);
    const input = parseSelfProfileUpdatePayload(body);

    const updated = await updateOwnPreferredLanguage(
      ctx,
      input.preferredLanguage,
    );

    return jsonNoStore({
      ok: true,
      user: {
        id: updated.id,
        email: updated.email,
        fullName: updated.full_name,
        role: updated.role,
        preferredLanguage: updated.preferred_language,
        isActive: updated.is_active,
      },
    });
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}
