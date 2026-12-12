import type { NextRequest } from "next/server";
import { jsonNoStore } from "@/lib/auth/errors";
import { requireFinanceOrManagement, requireRole } from "@/lib/auth/guards";
import { assertSameOrigin, readJsonBody } from "@/lib/auth/http";
import {
  DomainError,
  asRecord,
  handleRouteError,
  rejectUnexpectedKeys,
  requireCurrency,
  requireDateString,
  requirePositiveNumber,
} from "@/lib/data/validation";

export async function GET() {
  try {
    const ctx = await requireFinanceOrManagement();
    const { data, error } = await ctx.supabase
      .from("fx_rates")
      .select("id, rate_date, currency, units_per_usd, entered_by, created_at")
      .order("rate_date", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(100);

    if (error) {
      throw error;
    }

    return jsonNoStore({
      ok: true,
      fxRates: data ?? [],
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
    rejectUnexpectedKeys(raw, ["rateDate", "currency", "unitsPerUsd"]);

    const rateDate = requireDateString(raw.rateDate, "rateDate");
    const currency = requireCurrency(raw.currency, "currency");
    const unitsPerUsd = requirePositiveNumber(raw.unitsPerUsd, "unitsPerUsd");

    if (currency === "USD" && unitsPerUsd !== 1) {
      throw new DomainError(
        400,
        "INVALID_FX_RATE",
        "USD rate relative to USD must be 1.",
      );
    }

    const { data, error } = await ctx.supabase
      .from("fx_rates")
      .insert({
        rate_date: rateDate,
        currency,
        units_per_usd: unitsPerUsd,
        entered_by: ctx.userId,
      })
      .select("id, rate_date, currency, units_per_usd, entered_by, created_at")
      .single();

    if (error) {
      throw error;
    }

    return jsonNoStore(
      {
        ok: true,
        fxRate: data,
      },
      { status: 201 },
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
