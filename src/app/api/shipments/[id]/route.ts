import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import {
  DomainError,
  asRecord,
  handleRouteError,
  optionalDateString,
  optionalNonNegativeNumber,
  optionalPositiveId,
  optionalString,
  rejectUnexpectedKeys,
  requireNonEmptyString,
  requirePositiveId,
} from "@/lib/data/validation";

const FINANCE_ROLES = new Set([
  "system_admin",
  "accountant",
  "operations_manager",
]);

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireAuth();
    const { id } = await context.params;
    const shipmentId = requirePositiveId(id, "id");

    const [
      { data: shipment, error: shipmentError },
      { data: stageEvents, error: stagesError },
      { data: notes, error: notesError },
      { data: documents, error: docsError },
    ] = await Promise.all([
      ctx.supabase
        .from("shipments")
        .select(
          "id, ref_code, origin_country, port_of_entry, border_crossing, destination_city, destination_country, carrier_contact_id, containers, weight_kg, goods_description, etd_origin, ata_mersin, customs_cleared_date, border_crossed_date, delivered_date, current_stage, record_status, created_at, updated_at",
        )
        .eq("id", shipmentId)
        .single(),
      ctx.supabase
        .from("shipment_stage_events")
        .select(
          "id, shipment_id, stage, event_date, event_kind, corrects_event_id, correction_reason, approved_by, note, created_by, created_at",
        )
        .eq("shipment_id", shipmentId)
        .order("event_date", { ascending: true })
        .order("id", { ascending: true }),
      ctx.supabase
        .from("shipment_notes")
        .select("id, shipment_id, content, created_by, created_at, updated_at")
        .eq("shipment_id", shipmentId)
        .order("created_at", { ascending: false }),
      ctx.supabase
        .from("shipment_documents")
        .select(
          "id, shipment_id, file_name, document_type, mime_type, file_size_bytes, uploaded_by, created_at",
        )
        .eq("shipment_id", shipmentId)
        .order("created_at", { ascending: false }),
    ]);

    if (shipmentError || !shipment) {
      throw shipmentError ?? new DomainError(404, "NOT_FOUND", "Shipment not found.");
    }
    if (stagesError) throw stagesError;
    if (notesError) throw notesError;
    if (docsError) throw docsError;

    let carrierName: string | null = null;
    if (shipment.carrier_contact_id !== null) {
      const { data: carrier } = await ctx.supabase
        .from("contacts")
        .select("name")
        .eq("id", shipment.carrier_contact_id)
        .maybeSingle();
      carrierName = carrier?.name ?? null;
    }

    let pnl = null;
    let invoices: unknown[] = [];
    let expenses: unknown[] = [];

    if (FINANCE_ROLES.has(ctx.role)) {
      const [{ data: pnlData }, { data: invData }, { data: expData }] =
        await Promise.all([
          ctx.supabase
            .from("v_shipment_pnl")
            .select(
              "shipment_id, revenue_usd, amount_paid_usd, open_balance_usd, purchases_usd, expenses_usd, direct_cost_usd, gross_margin_usd, margin_pct",
            )
            .eq("shipment_id", shipmentId)
            .maybeSingle(),
          ctx.supabase
            .from("v_invoice_balances")
            .select(
              "sales_invoice_id, invoice_ref, client_name, invoice_date, due_date, currency, net_invoiced_usd, balance_usd, settlement_status",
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

      pnl = pnlData ?? null;
      invoices = invData ?? [];
      expenses = expData ?? [];
    } else if (ctx.role === "operations_employee") {
      const { data: myExpData } = await ctx.supabase
        .from("v_my_shipment_expenses")
        .select(
          "id, expense_ref, category, stage, expense_date, currency, amount_original, approval_status",
        )
        .eq("shipment_id", shipmentId)
        .order("expense_date", { ascending: false });
      expenses = myExpData ?? [];
    }

    return jsonNoStore({
      ok: true,
      canViewFinancials: FINANCE_ROLES.has(ctx.role),
      shipment: {
        ...shipment,
        carrier_name: carrierName,
      },
      stageEvents: stageEvents ?? [],
      notes: notes ?? [],
      documents: documents ?? [],
      pnl,
      invoices,
      expenses,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function PATCH(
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
      "originCountry",
      "portOfEntry",
      "borderCrossing",
      "destinationCity",
      "destinationCountry",
      "carrierContactId",
      "containers",
      "weightKg",
      "goodsDescription",
      "etdOrigin",
      "ataMersin",
      "customsClearedDate",
      "borderCrossedDate",
      "deliveredDate",
    ]);

    const updateFields: Record<string, unknown> = {};
    if (raw.originCountry !== undefined) {
      updateFields.origin_country = requireNonEmptyString(
        raw.originCountry,
        "originCountry",
        100,
      );
    }
    if (raw.portOfEntry !== undefined) {
      updateFields.port_of_entry = requireNonEmptyString(
        raw.portOfEntry,
        "portOfEntry",
        100,
      );
    }
    if (raw.borderCrossing !== undefined) {
      updateFields.border_crossing = optionalString(
        raw.borderCrossing,
        "borderCrossing",
        100,
      );
    }
    if (raw.destinationCity !== undefined) {
      updateFields.destination_city = requireNonEmptyString(
        raw.destinationCity,
        "destinationCity",
        100,
      );
    }
    if (raw.destinationCountry !== undefined) {
      updateFields.destination_country = requireNonEmptyString(
        raw.destinationCountry,
        "destinationCountry",
        100,
      );
    }
    if (raw.carrierContactId !== undefined) {
      updateFields.carrier_contact_id = optionalPositiveId(
        raw.carrierContactId,
        "carrierContactId",
      );
    }
    if (raw.containers !== undefined) {
      updateFields.containers = Math.trunc(
        optionalNonNegativeNumber(raw.containers, "containers") ?? 0,
      );
    }
    if (raw.weightKg !== undefined) {
      updateFields.weight_kg =
        optionalNonNegativeNumber(raw.weightKg, "weightKg") ?? 0;
    }
    if (raw.goodsDescription !== undefined) {
      updateFields.goods_description = requireNonEmptyString(
        raw.goodsDescription,
        "goodsDescription",
        1000,
      );
    }
    if (raw.etdOrigin !== undefined) {
      updateFields.etd_origin = optionalDateString(raw.etdOrigin, "etdOrigin");
    }
    if (raw.ataMersin !== undefined) {
      updateFields.ata_mersin = optionalDateString(raw.ataMersin, "ataMersin");
    }
    if (raw.customsClearedDate !== undefined) {
      updateFields.customs_cleared_date = optionalDateString(
        raw.customsClearedDate,
        "customsClearedDate",
      );
    }
    if (raw.borderCrossedDate !== undefined) {
      updateFields.border_crossed_date = optionalDateString(
        raw.borderCrossedDate,
        "borderCrossedDate",
      );
    }
    if (raw.deliveredDate !== undefined) {
      updateFields.delivered_date = optionalDateString(
        raw.deliveredDate,
        "deliveredDate",
      );
    }

    if (Object.keys(updateFields).length === 0) {
      throw new DomainError(400, "NO_UPDATES", "No valid update fields supplied.");
    }

    const { data: shipment, error } = await ctx.supabase
      .from("shipments")
      .update(updateFields)
      .eq("id", shipmentId)
      .select(
        "id, ref_code, origin_country, port_of_entry, border_crossing, destination_city, destination_country, carrier_contact_id, containers, weight_kg, goods_description, etd_origin, ata_mersin, customs_cleared_date, border_crossed_date, delivered_date, current_stage, record_status, created_at, updated_at",
      )
      .single();

    if (error || !shipment) {
      throw error ?? new DomainError(404, "NOT_FOUND", "Shipment not found.");
    }

    return jsonNoStore({
      ok: true,
      shipment,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
