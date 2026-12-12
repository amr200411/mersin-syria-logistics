import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import {
  DomainError,
  asRecord,
  handleRouteError,
  optionalString,
  rejectUnexpectedKeys,
  requireCurrency,
  requireDateString,
  requireNonEmptyString,
  requirePositiveId,
  requirePositiveNumber,
  requireStage,
} from "@/lib/data/validation";

const FINANCE_ROLES = new Set([
  "system_admin",
  "accountant",
  "operations_manager",
]);

export async function GET() {
  try {
    const ctx = await requireAuth();

    if (ctx.role === "read_only_employee") {
      throw new DomainError(
        403,
        "FORBIDDEN",
        "Read-only employees do not have access to shipment expenses.",
      );
    }

    const isFinance = FINANCE_ROLES.has(ctx.role);
    const expenseSelect = isFinance
      ? "id, expense_ref, payee_id, shipment_id, stage, category_id, category, expense_date, currency, amount_original, fx_rate, fx_rate_date, amount_usd, approval_status, submitted_by, submitted_at, escalated_by, escalated_at, reviewed_by, reviewed_at, decision_note, receipt_storage_path, created_at"
      : "id, expense_ref, payee_id, shipment_id, stage, category_id, category, expense_date, currency, amount_original, approval_status, submitted_by, submitted_at, decision_note, receipt_storage_path, created_at";

    const viewName = isFinance
      ? "v_shipment_expenses_financial"
      : "v_my_shipment_expenses";

    const { data: expenses, error } = await ctx.supabase
      .from(viewName)
      .select(expenseSelect)
      .order("expense_date", { ascending: false })
      .order("id", { ascending: false });

    if (error) {
      throw error;
    }

    return jsonNoStore({
      ok: true,
      canViewFinancials: isFinance,
      expenses: expenses ?? [],
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const ctx = await requireRole([
      "system_admin",
      "accountant",
      "operations_employee",
    ]);

    const raw = asRecord(await readJsonBody(request));
    rejectUnexpectedKeys(raw, [
      "expenseRef",
      "payeeId",
      "shipmentId",
      "stage",
      "categoryId",
      "expenseDate",
      "currency",
      "amountOriginal",
      "receiptStoragePath",
    ]);

    const expenseRef = requireNonEmptyString(
      raw.expenseRef,
      "expenseRef",
      60,
    );
    const payeeId = requirePositiveId(raw.payeeId, "payeeId");
    const shipmentId = requirePositiveId(raw.shipmentId, "shipmentId");
    const stage = requireStage(raw.stage, "stage");
    const categoryId = requirePositiveId(raw.categoryId, "categoryId");
    const expenseDate = requireDateString(raw.expenseDate, "expenseDate");
    const currency = requireCurrency(raw.currency, "currency");
    const amountOriginal = requirePositiveNumber(
      raw.amountOriginal,
      "amountOriginal",
    );
    const receiptStoragePath =
      optionalString(raw.receiptStoragePath, "receiptStoragePath", 500) ?? null;

    if (
      ctx.role === "operations_employee" &&
      receiptStoragePath !== null &&
      !receiptStoragePath.startsWith(`${ctx.userId}/`)
    ) {
      throw new DomainError(
        403,
        "INVALID_RECEIPT_PATH",
        "Receipt path must belong to your authenticated upload folder.",
      );
    }

    const { data, error } = await ctx.supabase.rpc(
      "submit_pending_shipment_expense",
      {
        p_expense_ref: expenseRef,
        p_payee_id: payeeId,
        p_shipment_id: shipmentId,
        p_stage: stage,
        p_category_id: categoryId,
        p_expense_date: expenseDate,
        p_currency: currency,
        p_amount_original: amountOriginal,
        p_receipt_storage_path: receiptStoragePath,
      },
    );

    if (error) {
      throw error;
    }

    const row = Array.isArray(data) ? data[0] : data;

    return jsonNoStore(
      {
        ok: true,
        expense: row ?? null,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
