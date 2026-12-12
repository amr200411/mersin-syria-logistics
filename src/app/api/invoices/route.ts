import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireFinanceOrManagement, requireRole } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import {
  DomainError,
  asRecord,
  handleRouteError,
  optionalDateString,
  optionalNonNegativeNumber,
  optionalString,
  rejectUnexpectedKeys,
  requireCurrency,
  requireDateString,
  requireNonEmptyString,
  requirePositiveId,
  requirePositiveNumber,
} from "@/lib/data/validation";

export async function GET() {
  try {
    const ctx = await requireFinanceOrManagement();

    const { data: invoices, error } = await ctx.supabase
      .from("v_invoice_balances")
      .select(
        "sales_invoice_id, invoice_ref, client_id, client_name, shipment_id, shipment_ref_code, invoice_date, due_date, payment_terms_days, currency, fx_rate, line_count, subtotal_original, subtotal_usd, gross_invoiced_original, gross_invoiced_usd, credited_usd, net_invoiced_original, net_invoiced_usd, amount_paid_usd, balance_original, balance_usd, settlement_status, ageing_bucket, credit_limit_warning_triggered",
      )
      .order("invoice_date", { ascending: false })
      .order("sales_invoice_id", { ascending: false });

    if (error) {
      throw error;
    }

    return jsonNoStore({
      ok: true,
      canIssue: ctx.role === "system_admin" || ctx.role === "accountant",
      invoices: invoices ?? [],
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const ctx = await requireRole(["system_admin", "accountant"]);

    const raw = asRecord(await readJsonBody(request));
    rejectUnexpectedKeys(raw, [
      "invoiceRef",
      "clientId",
      "shipmentId",
      "invoiceDate",
      "currency",
      "paymentTermsDays",
      "dueDate",
      "weightShareKg",
      "containerShare",
      "notes",
      "lines",
    ]);

    const invoiceRef = requireNonEmptyString(
      raw.invoiceRef,
      "invoiceRef",
      60,
    );
    const clientId = requirePositiveId(raw.clientId, "clientId");
    const shipmentId = requirePositiveId(raw.shipmentId, "shipmentId");
    const invoiceDate = requireDateString(raw.invoiceDate, "invoiceDate");
    const currency = requireCurrency(raw.currency, "currency");
    const paymentTermsDays = Math.trunc(
      optionalNonNegativeNumber(raw.paymentTermsDays, "paymentTermsDays") ?? 0,
    );
    const dueDate = optionalDateString(raw.dueDate, "dueDate") ?? null;
    const weightShareKg =
      optionalNonNegativeNumber(raw.weightShareKg, "weightShareKg") ?? null;
    const containerShare =
      optionalNonNegativeNumber(raw.containerShare, "containerShare") ?? null;
    const notes = optionalString(raw.notes, "notes", 2000) ?? null;

    if (!Array.isArray(raw.lines) || raw.lines.length < 1) {
      throw new DomainError(
        400,
        "MISSING_LINES",
        "At least one invoice line item is required.",
      );
    }

    const parsedLines = raw.lines.map((item, idx) => {
      const line = asRecord(item, `Line #${idx + 1} must be an object.`);
      rejectUnexpectedKeys(line, [
        "description",
        "quantity",
        "unit",
        "unitPriceOriginal",
      ]);
      return {
        description: requireNonEmptyString(
          line.description,
          `lines[${idx}].description`,
          300,
        ),
        quantity: requirePositiveNumber(
          line.quantity,
          `lines[${idx}].quantity`,
        ),
        unit: requireNonEmptyString(line.unit, `lines[${idx}].unit`, 40),
        unit_price_original: requirePositiveNumber(
          line.unitPriceOriginal,
          `lines[${idx}].unitPriceOriginal`,
        ),
      };
    });

    const { data, error } = await ctx.supabase.rpc("issue_sales_invoice", {
      p_invoice_ref: invoiceRef,
      p_client_id: clientId,
      p_shipment_id: shipmentId,
      p_invoice_date: invoiceDate,
      p_currency: currency,
      p_payment_terms_days: paymentTermsDays,
      p_due_date: dueDate,
      p_weight_share_kg: weightShareKg,
      p_container_share: containerShare,
      p_notes: notes,
      p_lines: parsedLines,
    });

    if (error) {
      if (
        error.code === "PGRST202" ||
        (error.message ?? "").includes("issue_sales_invoice")
      ) {
        return jsonNoStore(
          {
            ok: false,
            error: {
              code: "INVOICE_RPC_NOT_DEPLOYED",
              message:
                "Database RPC issue_sales_invoice is not yet deployed to Supabase Staging. Apply migration 20261212000010_issue_sales_invoice_rpc.sql to enable atomic invoice issuance.",
            },
          },
          { status: 501 },
        );
      }
      throw error;
    }

    return jsonNoStore(
      {
        ok: true,
        invoice: data,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
