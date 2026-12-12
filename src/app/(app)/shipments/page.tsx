import { redirect } from "next/navigation";
import { Suspense } from "react";
import {
  ShipmentsClient,
  type CarrierOption,
  type ShipmentPnlSummary,
  type ShipmentRow,
} from "@/components/ShipmentsClient";
import { requireAuth } from "@/lib/auth/guards";

const FINANCE_ROLES = new Set([
  "system_admin",
  "accountant",
  "operations_manager",
]);

async function ShipmentsContent() {
  let ctx;
  try {
    ctx = await requireAuth();
  } catch {
    redirect("/login");
  }

  const [{ data: shipmentsData }, { data: vendorsData }] = await Promise.all([
    ctx.supabase
      .from("shipments")
      .select(
        "id, ref_code, origin_country, port_of_entry, border_crossing, destination_city, destination_country, carrier_contact_id, containers, weight_kg, goods_description, etd_origin, ata_mersin, current_stage, record_status, created_at",
      )
      .order("created_at", { ascending: false }),
    ctx.supabase
      .from("contacts")
      .select("id, name")
      .eq("is_vendor", true)
      .eq("is_active", true)
      .order("name", { ascending: true }),
  ]);

  const rows = (shipmentsData ?? []) as ShipmentRow[];
  const carriers = (vendorsData ?? []) as CarrierOption[];
  const carrierMap = new Map(carriers.map((c) => [c.id, c.name]));

  const pnlMap = new Map<number, ShipmentPnlSummary>();
  if (FINANCE_ROLES.has(ctx.role) && rows.length > 0) {
    const { data: pnlRows } = await ctx.supabase
      .from("v_shipment_pnl")
      .select(
        "shipment_id, revenue_usd, expenses_usd, direct_cost_usd, gross_margin_usd, open_balance_usd",
      );
    for (const p of (pnlRows ?? []) as ShipmentPnlSummary[]) {
      pnlMap.set(p.shipment_id, p);
    }
  }

  const initialShipments = rows.map((s) => ({
    ...s,
    carrier_name:
      s.carrier_contact_id !== null
        ? (carrierMap.get(s.carrier_contact_id) ?? null)
        : null,
    ...(FINANCE_ROLES.has(ctx.role) ? { pnl: pnlMap.get(s.id) ?? null } : {}),
  }));

  return (
    <ShipmentsClient
      initialShipments={initialShipments}
      carriers={carriers}
      currentLang={ctx.profile.preferred_language}
      currentRole={ctx.role}
    />
  );
}

export default function ShipmentsPage() {
  return (
    <Suspense
      fallback={<div className="text-sm text-slate-500">Loading...</div>}
    >
      <ShipmentsContent />
    </Suspense>
  );
}
