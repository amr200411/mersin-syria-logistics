import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import {
  asRecord,
  handleRouteError,
  rejectUnexpectedKeys,
  requireNonEmptyString,
  requirePositiveId,
} from "@/lib/data/validation";

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);
    const ctx = await requireRole(["system_admin", "operations_employee"]);
    const { id } = await context.params;
    const shipmentId = requirePositiveId(id, "id");

    const raw = asRecord(await readJsonBody(request));
    rejectUnexpectedKeys(raw, ["content"]);

    const content = requireNonEmptyString(raw.content, "content", 2000);

    const { data: note, error } = await ctx.supabase
      .from("shipment_notes")
      .insert({
        shipment_id: shipmentId,
        content,
        created_by: ctx.userId,
      })
      .select("id, shipment_id, content, created_by, created_at, updated_at")
      .single();

    if (error) {
      throw error;
    }

    return jsonNoStore(
      {
        ok: true,
        note,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
