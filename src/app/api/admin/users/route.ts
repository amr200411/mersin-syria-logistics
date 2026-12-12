import type { NextRequest } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import { requireAdmin } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import { listUsersAsAdmin, provisionUserAsAdmin } from "@/lib/auth/provisioning";
import { parseCreateUserPayload } from "@/lib/auth/validation";

export async function GET() {
  try {
    const ctx = await requireAdmin();
    const users = await listUsersAsAdmin(ctx);

    return jsonNoStore({
      ok: true,
      users,
    });
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const ctx = await requireAdmin();
    const body = await readJsonBody(request);
    const input = parseCreateUserPayload(body);

    const adminClient = createAdminClient();
    const user = await provisionUserAsAdmin(ctx, adminClient, input);

    return jsonNoStore(
      {
        ok: true,
        user,
      },
      { status: 201 },
    );
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}
