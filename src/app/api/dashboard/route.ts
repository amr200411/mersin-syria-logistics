import { jsonNoStore, toAuthErrorResponse } from "@/lib/auth/errors";
import { requireAuth } from "@/lib/auth/guards";
import { getDashboardSummary } from "@/lib/data/dashboard";

export async function GET() {
  try {
    const ctx = await requireAuth();
    const summary = await getDashboardSummary(ctx);
    return jsonNoStore({ ok: true, summary });
  } catch (error) {
    return toAuthErrorResponse(error);
  }
}
