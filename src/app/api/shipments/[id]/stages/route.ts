import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import {
  DomainError,
  asRecord,
  handleRouteError,
  optionalPositiveId,
  optionalString,
  rejectUnexpectedKeys,
  requireDateString,
  requirePositiveId,
  requireStage,
} from "@/lib/data/validation";

const STAGE_DATE_COLUMN: Record<string, string> = {
  at_origin: "etd_origin",
  at_mersin: "ata_mersin",
  customs_clearance: "customs_cleared_date",
  crossing: "border_crossed_date",
  delivered: "delivered_date",
};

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
    rejectUnexpectedKeys(raw, [
      "stage",
      "eventDate",
      "eventKind",
      "correctsEventId",
      "correctionReason",
      "note",
    ]);

    const stage = requireStage(raw.stage, "stage");
    const eventDate = requireDateString(raw.eventDate, "eventDate");
    const eventKind =
      raw.eventKind === undefined ? "progression" : String(raw.eventKind);

    if (eventKind !== "progression" && eventKind !== "correction") {
      throw new DomainError(
        400,
        "INVALID_EVENT_KIND",
        "eventKind must be progression or correction.",
      );
    }

    let correctsEventId: number | null = null;
    let correctionReason: string | null = null;

    if (eventKind === "correction") {
      if (ctx.role !== "system_admin") {
        throw new DomainError(
          403,
          "FORBIDDEN",
          "Only an AAL2-verified system administrator can submit stage corrections.",
        );
      }
      correctsEventId =
        optionalPositiveId(raw.correctsEventId, "correctsEventId") ?? null;
      correctionReason =
        optionalString(raw.correctionReason, "correctionReason", 500) ?? null;

      if (!correctsEventId || !correctionReason) {
        throw new DomainError(
          400,
          "CORRECTION_REQUIRED",
          "Stage correction requires correctsEventId and correctionReason.",
        );
      }
    }

    const note = optionalString(raw.note, "note", 1000) ?? null;

    const { data: stageEvent, error } = await ctx.supabase
      .from("shipment_stage_events")
      .insert({
        shipment_id: shipmentId,
        stage,
        event_date: eventDate,
        event_kind: eventKind,
        corrects_event_id: correctsEventId,
        correction_reason: correctionReason,
        approved_by: eventKind === "correction" ? ctx.userId : null,
        note,
        created_by: ctx.userId,
      })
      .select(
        "id, shipment_id, stage, event_date, event_kind, corrects_event_id, correction_reason, approved_by, note, created_by, created_at",
      )
      .single();

    if (error) {
      throw error;
    }

    const dateCol = STAGE_DATE_COLUMN[stage];
    if (dateCol) {
      await ctx.supabase
        .from("shipments")
        .update({ [dateCol]: eventDate })
        .eq("id", shipmentId);
    }

    return jsonNoStore(
      {
        ok: true,
        stageEvent,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
