import { redirect } from "next/navigation";
import { Suspense } from "react";
import {
  InvoicesClient,
  type InvoiceBalanceRow,
  type InvoiceClientOption,
  type InvoiceShipmentOption,
} from "@/components/InvoicesClient";
import { requireFinanceOrManagement } from "@/lib/auth/guards";

async function InvoicesContent() {
  let ctx;
  try {
    ctx = await requireFinanceOrManagement();
  } catch {
    redirect("/dashboard");
  }

  const [{ data: invoicesData }, { data: clientsData }, { data: shipmentsData }] =
    await Promise.all([
      ctx.supabase
        .from("v_invoice_balances")
        .select(
          "sales_invoice_id, invoice_ref, client_id, client_name, shipment_id, shipment_ref_code, invoice_date, due_date, payment_terms_days, currency, fx_rate, line_count, subtotal_original, subtotal_usd, net_invoiced_original, net_invoiced_usd, amount_paid_usd, balance_original, balance_usd, settlement_status, ageing_bucket, credit_limit_warning_triggered",
        )
        .order("invoice_date", { ascending: false })
        .order("sales_invoice_id", { ascending: false }),
      ctx.supabase
        .from("contacts")
        .select("id, name")
        .eq("is_client", true)
        .eq("is_active", true)
        .order("name", { ascending: true }),
      ctx.supabase
        .from("shipments")
        .select("id, ref_code")
        .eq("record_status", "active")
        .order("created_at", { ascending: false }),
    ]);

  return (
    <InvoicesClient
      initialInvoices={(invoicesData ?? []) as InvoiceBalanceRow[]}
      clients={(clientsData ?? []) as InvoiceClientOption[]}
      shipments={(shipmentsData ?? []) as InvoiceShipmentOption[]}
      currentLang={ctx.profile.preferred_language}
      currentRole={ctx.role}
    />
  );
}

export default function InvoicesPage() {
  return (
    <Suspense
      fallback={<div className="text-sm text-slate-500">Loading...</div>}
    >
      <InvoicesContent />
    </Suspense>
  );
}
