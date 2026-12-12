import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireAuth, requireRole } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import {
  asRecord,
  handleRouteError,
  optionalDateString,
  optionalNonNegativeNumber,
  optionalPositiveId,
  optionalString,
  rejectUnexpectedKeys,
  requireNonEmptyString,
} from "@/lib/data/validation";

const FINANCE_ROLES = new Set([
  "system_admin",
  "accountant",
  "operations_manager",
]);

export async function GET() {
  try {
    const ctx = await requireAuth();

    const { data: shipments, error } = await ctx.supabase
      .from("shipments")
      .select(
        "id, ref_code, origin_country, port_of_entry, border_crossing, destination_city, destination_country, carrier_contact_id, containers, weight_kg, goods_description, etd_origin, ata_mersin, customs_cleared_date, border_crossed_date, delivered_date, current_stage, record_status, created_at, updated_at",
      )
      .order("created_at", { ascending: false });

    if (error) {
      throw error;
    }

    const rows = shipments ?? [];
    const carrierIds = Array.from(
      new Set(
        rows
          .map((s) => s.carrier_contact_id)
          .filter((id): id is number => id !== null),
      ),
    );

    const carrierMap = new Map<number, string>();
    if (carrierIds.length > 0) {
      const { data: carriers } = await ctx.supabase
        .from("contacts")
        .select("id, name")
        .in("id", carrierIds);
      for (const c of carriers ?? []) {
        carrierMap.set(c.id, c.name);
      }
    }

    const pnlMap = new Map<number, Record<string, unknown>>();
    if (FINANCE_ROLES.has(ctx.role) && rows.length > 0) {
      const { data: pnlRows } = await ctx.supabase
        .from("v_shipment_pnl")
        .select(
          "shipment_id, revenue_usd, expenses_usd, direct_cost_usd, gross_margin_usd, open_balance_usd",
        );
      for (const p of pnlRows ?? []) {
        pnlMap.set(p.shipment_id, p);
      }
    }

    const enriched = rows.map((s) => ({
      ...s,
      carrier_name:
        s.carrier_contact_id !== null
          ? (carrierMap.get(s.carrier_contact_id) ?? null)
          : null,
      ...(FINANCE_ROLES.has(ctx.role)
        ? { pnl: pnlMap.get(s.id) ?? null }
        : {}),
    }));

    return jsonNoStore({
      ok: true,
      canViewFinancials: FINANCE_ROLES.has(ctx.role),
      shipments: enriched,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

export async function POST(request: NextRequest) {
  try {
    assertSameOrigin(request);
    const ctx = await requireRole(["system_admin", "operations_employee"]);

    const raw = asRecord(await readJsonBody(request));
    rejectUnexpectedKeys(raw, [
      "refCode",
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
    ]);

    const refCode = requireNonEmptyString(raw.refCode, "refCode", 60);
    const originCountry = requireNonEmptyString(
      raw.originCountry,
      "originCountry",
      100,
    );
    const portOfEntry =
      optionalString(raw.portOfEntry, "portOfEntry", 100) ?? "Mersin";
    const borderCrossing =
      optionalString(raw.borderCrossing, "borderCrossing", 100) ?? null;
    const destinationCity = requireNonEmptyString(
      raw.destinationCity,
      "destinationCity",
      100,
    );
    const destinationCountry =
      optionalString(raw.destinationCountry, "destinationCountry", 100) ??
      "Syria";
    const carrierContactId =
      optionalPositiveId(raw.carrierContactId, "carrierContactId") ?? null;
    const containers = Math.trunc(
      optionalNonNegativeNumber(raw.containers, "containers") ?? 0,
    );
    const weightKg = optionalNonNegativeNumber(raw.weightKg, "weightKg") ?? 0;
    const goodsDescription = requireNonEmptyString(
      raw.goodsDescription,
      "goodsDescription",
      1000,
    );
    const etdOrigin =
      optionalDateString(raw.etdOrigin, "etdOrigin") ?? null;
    const ataMersin =
      optionalDateString(raw.ataMersin, "ataMersin") ?? null;

    const { data: shipment, error: insertError } = await ctx.supabase
      .from("shipments")
      .insert({
        ref_code: refCode,
        origin_country: originCountry,
        port_of_entry: portOfEntry,
        border_crossing: borderCrossing,
        destination_city: destinationCity,
        destination_country: destinationCountry,
        carrier_contact_id: carrierContactId,
        containers,
        weight_kg: weightKg,
        goods_description: goodsDescription,
        etd_origin: etdOrigin,
        ata_mersin: ataMersin,
        current_stage: "at_origin",
        record_status: "active",
        created_by: ctx.userId,
      })
      .select(
        "id, ref_code, origin_country, port_of_entry, border_crossing, destination_city, destination_country, carrier_contact_id, containers, weight_kg, goods_description, etd_origin, ata_mersin, customs_cleared_date, border_crossed_date, delivered_date, current_stage, record_status, created_at, updated_at",
      )
      .single();

    if (insertError) {
      throw insertError;
    }

    const initialDate = etdOrigin ?? new Date().toISOString().slice(0, 10);
    await ctx.supabase.from("shipment_stage_events").insert({
      shipment_id: shipment.id,
      stage: "at_origin",
      event_date: initialDate,
      event_kind: "progression",
      note: "Initial shipment creation",
      created_by: ctx.userId,
    });

    return jsonNoStore(
      {
        ok: true,
        shipment,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
