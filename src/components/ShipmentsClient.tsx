"use client";

import Link from "next/link";
import { useMemo, useState, type FormEvent } from "react";
import type { AppRole, PreferredLanguage } from "@/lib/auth/roles";
import { SHIPMENT_STAGES, type ShipmentStage } from "@/lib/data/validation";
import { getDictionary } from "@/lib/i18n";

export interface CarrierOption {
  id: number;
  name: string;
}

export interface ShipmentPnlSummary {
  shipment_id: number;
  revenue_usd: number;
  expenses_usd: number;
  direct_cost_usd: number;
  gross_margin_usd: number;
  open_balance_usd: number;
}

export interface ShipmentRow {
  id: number;
  ref_code: string;
  origin_country: string;
  port_of_entry: string;
  border_crossing: string | null;
  destination_city: string;
  destination_country: string;
  carrier_contact_id: number | null;
  carrier_name?: string | null;
  containers: number;
  weight_kg: number;
  goods_description: string;
  etd_origin: string | null;
  ata_mersin: string | null;
  current_stage: ShipmentStage;
  record_status: string;
  created_at: string;
  pnl?: ShipmentPnlSummary | null;
}

export function ShipmentsClient({
  initialShipments,
  carriers,
  currentLang,
  currentRole,
}: {
  initialShipments: ShipmentRow[];
  carriers: CarrierOption[];
  currentLang: PreferredLanguage;
  currentRole: AppRole;
}) {
  const dict = getDictionary(currentLang);
  const isAr = currentLang === "ar";
  const canWrite =
    currentRole === "system_admin" || currentRole === "operations_employee";
  const canViewFinancials =
    currentRole === "system_admin" ||
    currentRole === "accountant" ||
    currentRole === "operations_manager";

  const [shipments, setShipments] = useState<ShipmentRow[]>(initialShipments);
  const [search, setSearch] = useState("");
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // New shipment state
  const [refCode, setRefCode] = useState("");
  const [originCountry, setOriginCountry] = useState("China");
  const [portOfEntry, setPortOfEntry] = useState("Mersin");
  const [borderCrossing, setBorderCrossing] = useState("Cilvegözü");
  const [destinationCity, setDestinationCity] = useState("Aleppo");
  const [carrierContactId, setCarrierContactId] = useState("");
  const [containers, setContainers] = useState("1");
  const [weightKg, setWeightKg] = useState("24000");
  const [etdOrigin, setEtdOrigin] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [goodsDescription, setGoodsDescription] = useState("");

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return shipments.filter((s) => {
      if (stageFilter !== "all" && s.current_stage !== stageFilter) {
        return false;
      }
      if (!q) return true;
      return [
        s.ref_code,
        s.origin_country,
        s.destination_city,
        s.goods_description,
        s.carrier_name,
      ]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
    });
  }, [shipments, search, stageFilter]);

  async function reloadShipments() {
    const res = await fetch("/api/shipments");
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      shipments?: ShipmentRow[];
    } | null;
    if (res.ok && data?.ok && data.shipments) {
      setShipments(data.shipments);
    }
  }

  async function handleCreateShipment(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      const res = await fetch("/api/shipments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          refCode: refCode.trim(),
          originCountry: originCountry.trim(),
          portOfEntry: portOfEntry.trim() || "Mersin",
          borderCrossing: borderCrossing.trim() || null,
          destinationCity: destinationCity.trim(),
          destinationCountry: "Syria",
          carrierContactId: carrierContactId ? Number(carrierContactId) : null,
          containers: Number(containers || 0),
          weightKg: Number(weightKg || 0),
          etdOrigin: etdOrigin || null,
          goodsDescription: goodsDescription.trim(),
        }),
      });

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(
          data?.error?.message ??
            (isAr ? "فشل إنشاء الشحنة." : "Sevkiyat oluşturulamadı."),
        );
        return;
      }

      setRefCode("");
      setGoodsDescription("");
      await reloadShipments();
      setSuccessMsg(
        isAr ? "تم إنشاء الشحنة بنجاح." : "Sevkiyat başarıyla oluşturuldu.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">
            {dict.nav.shipments}
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {isAr
              ? "متابعة الشحنات عبر المراحل الست من بلد المنشأ إلى التسليم في سوريا."
              : "Çıkış ülkesinden Suriye teslimatına kadar 6 aşamalı sevkiyat takibi."}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <select
            value={stageFilter}
            onChange={(e) => setStageFilter(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          >
            <option value="all">
              {isAr ? "جميع المراحل" : "Tüm Aşamalar"}
            </option>
            {SHIPMENT_STAGES.map((stage) => (
              <option key={stage} value={stage}>
                {dict.stages[stage]}
              </option>
            ))}
          </select>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={isAr ? "بحث بالمرجع أو المدينة..." : "Referans, şehir veya mal ara..."}
            className="w-64 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          />
        </div>
      </div>

      {errorMsg && (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          {errorMsg}
        </div>
      )}
      {successMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800">
          {successMsg}
        </div>
      )}

      {canWrite && (
        <form
          onSubmit={handleCreateShipment}
          className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-sm"
        >
          <h2 className="text-sm font-semibold text-slate-800">
            {isAr ? "تسجيل شحنة جديدة" : "Yeni Sevkiyat Oluştur"}
          </h2>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "المرجع *" : "Referans Kodu *"}
              </label>
              <input
                type="text"
                required
                value={refCode}
                onChange={(e) => setRefCode(e.target.value)}
                placeholder="MSL-2026-001"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "بلد المنشأ *" : "Çıkış Ülkesi *"}
              </label>
              <input
                type="text"
                required
                value={originCountry}
                onChange={(e) => setOriginCountry(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "ميناء الدخول" : "Giriş Limanı"}
              </label>
              <input
                type="text"
                value={portOfEntry}
                onChange={(e) => setPortOfEntry(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "المعبر الحدودي" : "Sınır Kapısı"}
              </label>
              <input
                type="text"
                value={borderCrossing}
                onChange={(e) => setBorderCrossing(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "مدينة الوجهة (سوريا) *" : "Varış Şehri (Suriye) *"}
              </label>
              <input
                type="text"
                required
                value={destinationCity}
                onChange={(e) => setDestinationCity(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "الناقل / المورد" : "Taşıyıcı / Tedarikçi"}
              </label>
              <select
                value={carrierContactId}
                onChange={(e) => setCarrierContactId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">{isAr ? "— غير محدد —" : "— Seçilmedi —"}</option>
                {carriers.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "الحاويات" : "Konteyner"}
              </label>
              <input
                type="number"
                min="0"
                value={containers}
                onChange={(e) => setContainers(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "الوزن (كغ)" : "Ağırlık (kg)"}
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={weightKg}
                onChange={(e) => setWeightKg(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "تاريخ الانطلاق (ETD)" : "Çıkış Tarihi (ETD)"}
              </label>
              <input
                type="date"
                value={etdOrigin}
                onChange={(e) => setEtdOrigin(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-600 mb-1">
              {isAr ? "وصف البضاعة *" : "Yük Açıklaması *"}
            </label>
            <input
              type="text"
              required
              value={goodsDescription}
              onChange={(e) => setGoodsDescription(e.target.value)}
              placeholder={
                isAr ? "مثال: معدات صناعية / مواد غذائية" : "Örn: Gıda maddeleri, inşaat malzemesi"
              }
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {isAr ? "إنشاء الشحنة" : "Sevkiyatı Oluştur"}
          </button>
        </form>
      )}

      {/* Shipments table */}
      <div className="rounded-xl border border-slate-200 bg-white overflow-x-auto shadow-sm">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
            <tr>
              <th className="px-3 py-2.5 text-start">{isAr ? "المرجع" : "Referans"}</th>
              <th className="px-3 py-2.5 text-start">{isAr ? "المسار" : "Güzergah"}</th>
              <th className="px-3 py-2.5 text-start">{isAr ? "الناقل" : "Taşıyıcı"}</th>
              <th className="px-3 py-2.5 text-start">{isAr ? "الحمولة" : "Yük"}</th>
              <th className="px-3 py-2.5 text-start">{isAr ? "المرحلة الحالية" : "Mevcut Aşama"}</th>
              {canViewFinancials && (
                <>
                  <th className="px-3 py-2.5 text-start">
                    {isAr ? "الإيرادات (USD)" : "Gelir (USD)"}
                  </th>
                  <th className="px-3 py-2.5 text-start">
                    {isAr ? "الهامش الإجمالي (USD)" : "Brüt Marj (USD)"}
                  </th>
                </>
              )}
              <th className="px-3 py-2.5 text-start">{dict.common.actions}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.length === 0 ? (
              <tr>
                <td
                  colSpan={canViewFinancials ? 8 : 6}
                  className="px-3 py-6 text-center text-slate-500"
                >
                  {dict.common.noData}
                </td>
              </tr>
            ) : (
              filtered.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50">
                  <td className="px-3 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                    <Link
                      href={`/shipments/${s.id}`}
                      className="inline-block whitespace-nowrap text-blue-700 hover:underline"
                    >
                      {s.ref_code}
                    </Link>
                  </td>
                  <td className="px-3 py-2.5 text-slate-700">
                    {s.origin_country} → {s.port_of_entry} → {s.destination_city}
                  </td>
                  <td className="px-3 py-2.5 text-slate-600">
                    {s.carrier_name ?? "—"}
                  </td>
                  <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                    {s.containers} ctr / {Number(s.weight_kg).toLocaleString()} kg
                  </td>
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <span className="inline-block rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-800">
                      {dict.stages[s.current_stage] ?? s.current_stage}
                    </span>
                  </td>
                  {canViewFinancials && (
                    <>
                      <td className="px-3 py-2.5 text-slate-800 whitespace-nowrap">
                        ${Number(s.pnl?.revenue_usd ?? 0).toFixed(2)}
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-900 whitespace-nowrap">
                        ${Number(s.pnl?.gross_margin_usd ?? 0).toFixed(2)}
                      </td>
                    </>
                  )}
                  <td className="px-3 py-2.5 whitespace-nowrap">
                    <Link
                      href={`/shipments/${s.id}`}
                      className="inline-block text-xs font-medium text-blue-700 hover:underline"
                    >
                      {isAr ? "فتح التفاصيل" : "Detay"}
                    </Link>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
