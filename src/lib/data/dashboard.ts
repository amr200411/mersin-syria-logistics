import type { AuthContext } from "@/lib/auth/session";

export interface DashboardShipmentRow {
  id: number;
  ref_code: string;
  origin_country: string;
  destination_city: string;
  current_stage: string;
  record_status: string;
  etd_origin: string | null;
}

export interface DashboardSummary {
  activeShipments: number;
  deliveredShipments: number;
  cancelledShipments: number;
  contactsCount: number;
  stageCounts: Record<string, number>;
  recentShipments: DashboardShipmentRow[];
  financial: {
    openReceivablesUsd: number;
    totalRevenueUsd: number;
    totalMarginUsd: number;
    pendingExpensesCount: number;
    outstandingLoansUsd: number;
  } | null;
  myPendingExpensesCount: number | null;
}

const STAGES = [
  "at_origin",
  "at_sea",
  "at_mersin",
  "customs_clearance",
  "crossing",
  "delivered",
] as const;

export async function getDashboardSummary(
  ctx: AuthContext,
): Promise<DashboardSummary> {
  const [{ data: shipments }, { count: contactsCount }] = await Promise.all([
    ctx.supabase
      .from("shipments")
      .select(
        "id, ref_code, origin_country, destination_city, current_stage, record_status, etd_origin",
      )
      .order("created_at", { ascending: false }),
    ctx.supabase.from("contacts").select("*", { count: "exact", head: true }),
  ]);

  const shipmentRows = (shipments ?? []) as DashboardShipmentRow[];
  const stageCounts: Record<string, number> = {};
  for (const s of STAGES) {
    stageCounts[s] = 0;
  }

  let activeShipments = 0;
  let deliveredShipments = 0;
  let cancelledShipments = 0;

  for (const row of shipmentRows) {
    if (row.record_status === "cancelled") {
      cancelledShipments += 1;
      continue;
    }
    activeShipments += 1;
    if (row.current_stage === "delivered") {
      deliveredShipments += 1;
    }
    if (Object.prototype.hasOwnProperty.call(stageCounts, row.current_stage)) {
      stageCounts[row.current_stage] += 1;
    }
  }

  let financial: DashboardSummary["financial"] = null;
  let myPendingExpensesCount: number | null = null;

  if (
    ctx.role === "system_admin" ||
    ctx.role === "operations_manager" ||
    ctx.role === "accountant"
  ) {
    const [invRes, pnlRes, expRes, loanRes] = await Promise.all([
      ctx.supabase.from("v_invoice_balances").select("balance_usd"),
      ctx.supabase
        .from("v_shipment_pnl")
        .select("revenue_usd, gross_margin_usd"),
      ctx.supabase
        .from("v_shipment_expenses_financial")
        .select("*", { count: "exact", head: true })
        .in("approval_status", ["pending", "escalated"]),
      ctx.supabase.from("v_loan_status").select("outstanding_principal_usd"),
    ]);

    const openReceivablesUsd = (invRes.data ?? []).reduce(
      (sum, row) => sum + Number(row.balance_usd ?? 0),
      0,
    );
    const totalRevenueUsd = (pnlRes.data ?? []).reduce(
      (sum, row) => sum + Number(row.revenue_usd ?? 0),
      0,
    );
    const totalMarginUsd = (pnlRes.data ?? []).reduce(
      (sum, row) => sum + Number(row.gross_margin_usd ?? 0),
      0,
    );
    const outstandingLoansUsd = (loanRes.data ?? []).reduce(
      (sum, row) => sum + Number(row.outstanding_principal_usd ?? 0),
      0,
    );

    financial = {
      openReceivablesUsd,
      totalRevenueUsd,
      totalMarginUsd,
      pendingExpensesCount: expRes.count ?? 0,
      outstandingLoansUsd,
    };
  } else if (ctx.role === "operations_employee") {
    const { count } = await ctx.supabase
      .from("v_my_shipment_expenses")
      .select("*", { count: "exact", head: true })
      .in("approval_status", ["pending", "escalated"]);
    myPendingExpensesCount = count ?? 0;
  }

  return {
    activeShipments,
    deliveredShipments,
    cancelledShipments,
    contactsCount: contactsCount ?? 0,
    stageCounts,
    recentShipments: shipmentRows.slice(0, 8),
    financial,
    myPendingExpensesCount,
  };
}
