import Link from "next/link";
import { Suspense } from "react";
import { requireAuth } from "@/lib/auth/guards";
import { getDashboardSummary } from "@/lib/data/dashboard";
import { getDictionary } from "@/lib/i18n";

function fmtUsd(value: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
  }).format(value);
}

async function DashboardContent() {
  const ctx = await requireAuth();
  const dict = getDictionary(ctx.profile.preferred_language);
  const summary = await getDashboardSummary(ctx);

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-4 flex-wrap">
        <h1 className="text-2xl font-bold text-slate-900">
          {dict.dashboard.title}
        </h1>
        <div className="flex items-center gap-2 text-xs">
          <Link
            href="/shipments"
            className="rounded-md bg-slate-900 px-3 py-2 font-medium text-white hover:bg-slate-800"
          >
            {dict.nav.shipments}
          </Link>
          <Link
            href="/contacts"
            className="rounded-md border border-slate-300 bg-white px-3 py-2 font-medium text-slate-700 hover:bg-slate-100"
          >
            {dict.nav.contacts}
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-lg bg-white border border-slate-200 p-4">
          <div className="text-xs font-medium text-slate-500">
            {dict.dashboard.activeShipments}
          </div>
          <div className="mt-1 text-2xl font-bold text-slate-900">
            {summary.activeShipments}
          </div>
        </div>

        <div className="rounded-lg bg-white border border-slate-200 p-4">
          <div className="text-xs font-medium text-slate-500">
            {dict.dashboard.deliveredShipments}
          </div>
          <div className="mt-1 text-2xl font-bold text-emerald-700">
            {summary.deliveredShipments}
          </div>
        </div>

        <div className="rounded-lg bg-white border border-slate-200 p-4">
          <div className="text-xs font-medium text-slate-500">
            {dict.dashboard.contactsCount}
          </div>
          <div className="mt-1 text-2xl font-bold text-slate-900">
            {summary.contactsCount}
          </div>
        </div>

        {summary.financial ? (
          <div className="rounded-lg bg-white border border-slate-200 p-4">
            <div className="text-xs font-medium text-slate-500">
              {dict.dashboard.pendingExpenses}
            </div>
            <div className="mt-1 text-2xl font-bold text-amber-700">
              {summary.financial.pendingExpensesCount}
            </div>
          </div>
        ) : summary.myPendingExpensesCount !== null ? (
          <div className="rounded-lg bg-white border border-slate-200 p-4">
            <div className="text-xs font-medium text-slate-500">
              {dict.dashboard.myPendingExpenses}
            </div>
            <div className="mt-1 text-2xl font-bold text-amber-700">
              {summary.myPendingExpensesCount}
            </div>
          </div>
        ) : (
          <div className="rounded-lg bg-white border border-slate-200 p-4">
            <div className="text-xs font-medium text-slate-500">
              {dict.common.status}
            </div>
            <div className="mt-1 text-lg font-semibold text-slate-700">
              {dict.roles[ctx.role]}
            </div>
          </div>
        )}
      </div>

      {summary.financial && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-lg bg-white border border-slate-200 p-4">
            <div className="text-xs font-medium text-slate-500">
              {dict.dashboard.openReceivablesUsd}
            </div>
            <div className="mt-1 text-xl font-bold text-slate-900">
              {fmtUsd(summary.financial.openReceivablesUsd)}
            </div>
          </div>
          <div className="rounded-lg bg-white border border-slate-200 p-4">
            <div className="text-xs font-medium text-slate-500">
              {dict.dashboard.totalRevenueUsd}
            </div>
            <div className="mt-1 text-xl font-bold text-slate-900">
              {fmtUsd(summary.financial.totalRevenueUsd)}
            </div>
          </div>
          <div className="rounded-lg bg-white border border-slate-200 p-4">
            <div className="text-xs font-medium text-slate-500">
              {dict.dashboard.totalMarginUsd}
            </div>
            <div className="mt-1 text-xl font-bold text-emerald-700">
              {fmtUsd(summary.financial.totalMarginUsd)}
            </div>
          </div>
          <div className="rounded-lg bg-white border border-slate-200 p-4">
            <div className="text-xs font-medium text-slate-500">
              {dict.dashboard.outstandingLoansUsd}
            </div>
            <div className="mt-1 text-xl font-bold text-slate-900">
              {fmtUsd(summary.financial.outstandingLoansUsd)}
            </div>
          </div>
        </div>
      )}

      <div className="rounded-lg bg-white border border-slate-200 p-5">
        <h2 className="text-sm font-semibold text-slate-900 mb-3">
          {dict.dashboard.stageBreakdown}
        </h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {Object.entries(summary.stageCounts).map(([stage, count]) => (
            <div
              key={stage}
              className="rounded-md bg-slate-50 border border-slate-200 p-3 text-center"
            >
              <div className="text-xs text-slate-600">
                {dict.stages[stage] ?? stage}
              </div>
              <div className="text-lg font-bold text-slate-900 mt-1">
                {count}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="rounded-lg bg-white border border-slate-200 overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">
            {dict.dashboard.recentShipments}
          </h2>
          <Link
            href="/shipments"
            className="text-xs font-medium text-sky-700 hover:underline"
          >
            {dict.nav.shipments}
          </Link>
        </div>

        {summary.recentShipments.length === 0 ? (
          <div className="p-6 text-sm text-slate-500">{dict.common.noData}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-start">
              <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-2.5 text-start font-medium">Ref</th>
                  <th className="px-4 py-2.5 text-start font-medium">Route</th>
                  <th className="px-4 py-2.5 text-start font-medium">
                    {dict.common.status}
                  </th>
                  <th className="px-4 py-2.5 text-start font-medium">ETD</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {summary.recentShipments.map((s) => (
                  <tr key={s.id} className="hover:bg-slate-50">
                    <td className="px-4 py-2.5 font-medium">
                      <Link
                        href={`/shipments/${s.id}`}
                        className="text-sky-700 hover:underline"
                      >
                        {s.ref_code}
                      </Link>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700">
                      {s.origin_country} → Mersin → {s.destination_city}
                    </td>
                    <td className="px-4 py-2.5">
                      <span
                        className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ${
                          s.record_status === "cancelled"
                            ? "bg-rose-100 text-rose-800"
                            : "bg-sky-100 text-sky-800"
                        }`}
                      >
                        {s.record_status === "cancelled"
                          ? "Cancelled"
                          : (dict.stages[s.current_stage] ?? s.current_stage)}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-slate-500">
                      {s.etd_origin ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default function DashboardPage() {
  return (
    <Suspense
      fallback={<div className="text-sm text-slate-500">Loading...</div>}
    >
      <DashboardContent />
    </Suspense>
  );
}
