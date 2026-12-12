import type { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { AuthzError, jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import { requireAdmin } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import { updateUserAsAdmin } from "@/lib/auth/provisioning";
import { isValidUuid } from "@/lib/auth/roles";
import { parseUpdateUserPayload } from "@/lib/auth/validation";

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);
    const ctx = await requireAdmin();
    const { id } = await context.params;

    if (!isValidUuid(id)) {
      throw new AuthzError(400, "VALIDATION_ERROR", "Invalid user id UUID.");
    }

    const body = await readJsonBody(request);
    const input = parseUpdateUserPayload(body);

    const adminClient = createAdminClient();
    const user = await updateUserAsAdmin(ctx, adminClient, id.trim(), input);

    return jsonNoStore({
      ok: true,
      user,
    });
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}
