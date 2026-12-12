import { notFound, redirect } from "next/navigation";
import { Suspense } from "react";
import {
  ShipmentDetailClient,
  type ShipmentDetailData,
  type ShipmentDetailExpense,
  type ShipmentDetailInvoice,
  type ShipmentDetailPnl,
  type ShipmentDocRow,
  type ShipmentNoteRow,
  type StageEventRow,
} from "@/components/ShipmentDetailClient";
import { requireAuth } from "@/lib/auth/guards";

const FINANCE_ROLES = new Set([
  "system_admin",
  "accountant",
  "operations_manager",
]);

async function ShipmentDetailContent({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  let ctx;
  try {
    ctx = await requireAuth();
  } catch {
    redirect("/login");
  }

  const { id } = await params;
  const shipmentId = /^\d+$/.test(id) ? Number(id) : 0;
  if (!Number.isSafeInteger(shipmentId) || shipmentId <= 0) {
    notFound();
  }

  const [
    { data: shipment },
    { data: stageEvents },
    { data: notes },
    { data: documents },
  ] = await Promise.all([
    ctx.supabase
      .from("shipments")
      .select(
        "id, ref_code, origin_country, port_of_entry, border_crossing, destination_city, destination_country, carrier_contact_id, containers, weight_kg, goods_description, etd_origin, ata_mersin, customs_cleared_date, border_crossed_date, delivered_date, current_stage, record_status",
      )
      .eq("id", shipmentId)
      .maybeSingle(),
    ctx.supabase
      .from("shipment_stage_events")
      .select(
        "id, shipment_id, stage, event_date, event_kind, corrects_event_id, correction_reason, note, created_at",
      )
      .eq("shipment_id", shipmentId)
      .order("event_date", { ascending: true })
      .order("id", { ascending: true }),
    ctx.supabase
      .from("shipment_notes")
      .select("id, shipment_id, content, created_at")
      .eq("shipment_id", shipmentId)
      .order("created_at", { ascending: false }),
    ctx.supabase
      .from("shipment_documents")
      .select(
        "id, shipment_id, file_name, document_type, mime_type, file_size_bytes, created_at",
      )
      .eq("shipment_id", shipmentId)
      .order("created_at", { ascending: false }),
  ]);

  if (!shipment) {
    notFound();
  }

  let carrierName: string | null = null;
  if (shipment.carrier_contact_id !== null) {
    const { data: carrier } = await ctx.supabase
      .from("contacts")
      .select("name")
      .eq("id", shipment.carrier_contact_id)
      .maybeSingle();
    carrierName = carrier?.name ?? null;
  }

  let initialPnl: ShipmentDetailPnl | null = null;
  let initialInvoices: ShipmentDetailInvoice[] = [];
  let initialExpenses: ShipmentDetailExpense[] = [];

  if (FINANCE_ROLES.has(ctx.role)) {
    const [{ data: pnlData }, { data: invData }, { data: expData }] =
      await Promise.all([
        ctx.supabase
          .from("v_shipment_pnl")
          .select(
            "revenue_usd, amount_paid_usd, open_balance_usd, purchases_usd, expenses_usd, direct_cost_usd, gross_margin_usd, margin_pct",
          )
          .eq("shipment_id", shipmentId)
          .maybeSingle(),
        ctx.supabase
          .from("v_invoice_balances")
          .select(
            "sales_invoice_id, invoice_ref, client_name, invoice_date, net_invoiced_usd, balance_usd, settlement_status",
          )
          .eq("shipment_id", shipmentId)
          .order("invoice_date", { ascending: false }),
        ctx.supabase
          .from("v_shipment_expenses_financial")
          .select(
            "id, expense_ref, category, stage, expense_date, currency, amount_original, fx_rate, amount_usd, approval_status",
          )
          .eq("shipment_id", shipmentId)
          .order("expense_date", { ascending: false }),
      ]);

    initialPnl = (pnlData as ShipmentDetailPnl | null) ?? null;
    initialInvoices = (invData ?? []) as ShipmentDetailInvoice[];
    initialExpenses = (expData ?? []) as ShipmentDetailExpense[];
  } else if (ctx.role === "operations_employee") {
    const { data: myExpData } = await ctx.supabase
      .from("v_my_shipment_expenses")
      .select(
        "id, expense_ref, category, stage, expense_date, currency, amount_original, approval_status",
      )
      .eq("shipment_id", shipmentId)
      .order("expense_date", { ascending: false });

    initialExpenses = (myExpData ?? []) as ShipmentDetailExpense[];
  }

  return (
    <ShipmentDetailClient
      initialShipment={{
        ...(shipment as ShipmentDetailData),
        carrier_name: carrierName,
      }}
      initialStageEvents={(stageEvents ?? []) as StageEventRow[]}
      initialNotes={(notes ?? []) as ShipmentNoteRow[]}
      initialDocuments={(documents ?? []) as ShipmentDocRow[]}
      initialPnl={initialPnl}
      initialInvoices={initialInvoices}
      initialExpenses={initialExpenses}
      currentLang={ctx.profile.preferred_language}
      currentRole={ctx.role}
    />
  );
}

export default function ShipmentDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  return (
    <Suspense
      fallback={<div className="text-sm text-slate-500">Loading...</div>}
    >
      <ShipmentDetailContent params={params} />
    </Suspense>
  );
}
