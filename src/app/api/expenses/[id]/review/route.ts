import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireRole } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import {
  DomainError,
  asRecord,
  handleRouteError,
  optionalDateString,
  optionalString,
  rejectUnexpectedKeys,
  requirePositiveId,
  requirePositiveNumber,
} from "@/lib/data/validation";

const DECISIONS = ["approved", "rejected", "escalated"] as const;
type ReviewDecision = (typeof DECISIONS)[number];

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    assertSameOrigin(request);
    const ctx = await requireRole(["system_admin", "accountant"]);
    const { id } = await context.params;
    const expenseId = requirePositiveId(id, "id");

    const raw = asRecord(await readJsonBody(request));
    rejectUnexpectedKeys(raw, [
      "decision",
      "decisionNote",
      "adjustedFxRate",
      "adjustedFxRateDate",
    ]);

    const decisionNote =
      optionalString(raw.decisionNote, "decisionNote", 1000) ?? null;

    if (raw.adjustedFxRate !== undefined && raw.adjustedFxRate !== null && raw.adjustedFxRate !== "") {
      const fxRate = requirePositiveNumber(
        raw.adjustedFxRate,
        "adjustedFxRate",
      );
      const fxRateDate =
        optionalDateString(raw.adjustedFxRateDate, "adjustedFxRateDate") ??
        null;

      const { error: fxError } = await ctx.supabase.rpc(
        "adjust_pending_expense_fx",
        {
          p_expense_id: expenseId,
          p_fx_rate: fxRate,
          p_fx_rate_date: fxRateDate,
          p_decision_note: decisionNote,
        },
      );
      if (fxError) {
        throw fxError;
      }
    }

    let reviewed = null;
    if (raw.decision !== undefined) {
      const decision = String(raw.decision);
      if (!DECISIONS.includes(decision as ReviewDecision)) {
        throw new DomainError(
          400,
          "INVALID_DECISION",
          `decision must be one of ${DECISIONS.join(", ")}.`,
        );
      }

      const { data: reviewData, error: reviewError } = await ctx.supabase.rpc(
        "review_shipment_expense",
        {
          p_expense_id: expenseId,
          p_decision: decision,
          p_decision_note: decisionNote,
        },
      );
      if (reviewError) {
        throw reviewError;
      }
      reviewed = reviewData;
    } else if (
      raw.adjustedFxRate === undefined ||
      raw.adjustedFxRate === null ||
      raw.adjustedFxRate === ""
    ) {
      throw new DomainError(
        400,
        "NO_REVIEW_ACTION",
        "Supply a review decision and/or adjustedFxRate.",
      );
    }

    return jsonNoStore({
      ok: true,
      expense: reviewed,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
