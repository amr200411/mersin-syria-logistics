import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireFinanceOrManagement } from "@/lib/auth/guards";
import { DomainError, handleRouteError, requirePositiveId } from "@/lib/data/validation";

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireFinanceOrManagement();
    const { id } = await context.params;
    const invoiceId = requirePositiveId(id, "id");

    const [{ data: invoice, error: invError }, { data: lines, error: linesError }] =
      await Promise.all([
        ctx.supabase
          .from("v_invoice_balances")
          .select("*")
          .eq("sales_invoice_id", invoiceId)
          .maybeSingle(),
        ctx.supabase
          .from("sales_invoice_lines")
          .select(
            "id, sales_invoice_id, line_number, shipment_id, description, quantity, unit, unit_price_original, line_total_original, line_total_usd, weight_share_kg, container_share",
          )
          .eq("sales_invoice_id", invoiceId)
          .order("line_number", { ascending: true }),
      ]);

    if (invError) throw invError;
    if (!invoice) {
      throw new DomainError(404, "NOT_FOUND", "Invoice not found.");
    }
    if (linesError) throw linesError;

    return jsonNoStore({
      ok: true,
      invoice,
      lines: lines ?? [],
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
