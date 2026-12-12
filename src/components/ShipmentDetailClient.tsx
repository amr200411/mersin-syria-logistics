"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { AppRole, PreferredLanguage } from "@/lib/auth/roles";
import { SHIPMENT_STAGES, type ShipmentStage } from "@/lib/data/validation";
import { getDictionary } from "@/lib/i18n";

export interface StageEventRow {
  id: number;
  shipment_id: number;
  stage: ShipmentStage;
  event_date: string;
  event_kind: "progression" | "correction";
  corrects_event_id: number | null;
  correction_reason: string | null;
  note: string | null;
  created_at: string;
}

export interface ShipmentNoteRow {
  id: number;
  shipment_id: number;
  content: string;
  created_at: string;
}

export interface ShipmentDocRow {
  id: number;
  shipment_id: number;
  file_name: string;
  document_type: string | null;
  mime_type: string;
  file_size_bytes: number;
  created_at: string;
}

export interface ShipmentDetailData {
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
  customs_cleared_date: string | null;
  border_crossed_date: string | null;
  delivered_date: string | null;
  current_stage: ShipmentStage;
  record_status: string;
}

export interface ShipmentDetailPnl {
  revenue_usd: number;
  amount_paid_usd: number;
  open_balance_usd: number;
  purchases_usd: number;
  expenses_usd: number;
  direct_cost_usd: number;
  gross_margin_usd: number;
  margin_pct: number;
}

export interface ShipmentDetailInvoice {
  sales_invoice_id: number;
  invoice_ref: string;
  client_name: string;
  invoice_date: string;
  net_invoiced_usd: number;
  balance_usd: number;
  settlement_status: string;
}

export interface ShipmentDetailExpense {
  id: number;
  expense_ref: string;
  category: string;
  stage: string;
  expense_date: string;
  currency: string;
  amount_original: number;
  approval_status: string;
  fx_rate?: number;
  amount_usd?: number;
}

export function ShipmentDetailClient({
  initialShipment,
  initialStageEvents,
  initialNotes,
  initialDocuments,
  initialPnl,
  initialInvoices,
  initialExpenses,
  currentLang,
  currentRole,
}: {
  initialShipment: ShipmentDetailData;
  initialStageEvents: StageEventRow[];
  initialNotes: ShipmentNoteRow[];
  initialDocuments: ShipmentDocRow[];
  initialPnl: ShipmentDetailPnl | null;
  initialInvoices: ShipmentDetailInvoice[];
  initialExpenses: ShipmentDetailExpense[];
  currentLang: PreferredLanguage;
  currentRole: AppRole;
}) {
  const dict = getDictionary(currentLang);
  const isAr = currentLang === "ar";
  const canWriteOps =
    (currentRole === "system_admin" || currentRole === "operations_employee") &&
    initialShipment.record_status === "active";
  const isAdmin = currentRole === "system_admin";
  const canViewFinancials =
    currentRole === "system_admin" ||
    currentRole === "accountant" ||
    currentRole === "operations_manager";

  const [shipment, setShipment] =
    useState<ShipmentDetailData>(initialShipment);
  const [stageEvents, setStageEvents] =
    useState<StageEventRow[]>(initialStageEvents);
  const [notes, setNotes] = useState<ShipmentNoteRow[]>(initialNotes);
  const [documents, setDocuments] =
    useState<ShipmentDocRow[]>(initialDocuments);
  const [pnl, setPnl] = useState<ShipmentDetailPnl | null>(initialPnl);
  const [invoices, setInvoices] =
    useState<ShipmentDetailInvoice[]>(initialInvoices);
  const [expenses, setExpenses] =
    useState<ShipmentDetailExpense[]>(initialExpenses);

  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const currentIdx = SHIPMENT_STAGES.indexOf(shipment.current_stage);
  const nextStage =
    currentIdx >= 0 && currentIdx < SHIPMENT_STAGES.length - 1
      ? SHIPMENT_STAGES[currentIdx + 1]
      : null;

  const [eventDate, setEventDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [stageNote, setStageNote] = useState("");
  const [noteContent, setNoteContent] = useState("");
  const [docType, setDocType] = useState("Bill of Lading");
  const [fileToUpload, setFileToUpload] = useState<File | null>(null);

  // Admin correction form
  const [correctionStage, setCorrectionStage] =
    useState<ShipmentStage>("at_origin");
  const [correctsEventId, setCorrectsEventId] = useState("");
  const [correctionReason, setCorrectionReason] = useState("");
  const [correctionDate, setCorrectionDate] = useState(() =>
    new Date().toISOString().slice(0, 10),
  );

  async function reloadDetail() {
    const res = await fetch(`/api/shipments/${shipment.id}`);
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      shipment?: ShipmentDetailData;
      stageEvents?: StageEventRow[];
      notes?: ShipmentNoteRow[];
      documents?: ShipmentDocRow[];
      pnl?: ShipmentDetailPnl | null;
      invoices?: ShipmentDetailInvoice[];
      expenses?: ShipmentDetailExpense[];
    } | null;

    if (res.ok && data?.ok && data.shipment) {
      setShipment(data.shipment);
      setStageEvents(data.stageEvents ?? []);
      setNotes(data.notes ?? []);
      setDocuments(data.documents ?? []);
      setPnl(data.pnl ?? null);
      setInvoices(data.invoices ?? []);
      setExpenses(data.expenses ?? []);
    }
  }

  async function handleAdvanceStage(e: FormEvent) {
    e.preventDefault();
    if (!nextStage) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      const res = await fetch(`/api/shipments/${shipment.id}/stages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: nextStage,
          eventDate,
          eventKind: "progression",
          note: stageNote.trim() || null,
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(
          data?.error?.message ??
            (isAr ? "فشل تحديث المرحلة." : "Aşama güncellenemedi."),
        );
        return;
      }

      setStageNote("");
      await reloadDetail();
      setSuccessMsg(
        isAr ? "تمت ترقية المرحلة بنجاح." : "Sevkiyat aşaması ilerletildi.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleAdminCorrection(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      const res = await fetch(`/api/shipments/${shipment.id}/stages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          stage: correctionStage,
          eventDate: correctionDate,
          eventKind: "correction",
          correctsEventId: Number(correctsEventId),
          correctionReason: correctionReason.trim(),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error?.message ?? "Stage correction failed.");
        return;
      }

      setCorrectionReason("");
      await reloadDetail();
      setSuccessMsg(
        isAr ? "تم تسجيل تصحيح المرحلة." : "Aşama düzeltmesi kaydedildi.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleAddNote(e: FormEvent) {
    e.preventDefault();
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      const res = await fetch(`/api/shipments/${shipment.id}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: noteContent.trim() }),
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error?.message ?? "Failed to save note.");
        return;
      }

      setNoteContent("");
      await reloadDetail();
      setSuccessMsg(isAr ? "تمت إضافة الملاحظة." : "Not eklendi.");
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadDocument(e: FormEvent) {
    e.preventDefault();
    if (!fileToUpload) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setBusy(true);

    try {
      const fd = new FormData();
      fd.append("file", fileToUpload);
      fd.append("documentType", docType.trim());

      const res = await fetch(`/api/shipments/${shipment.id}/documents`, {
        method: "POST",
        body: fd,
      });
      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok) {
        setErrorMsg(data?.error?.message ?? "Upload failed.");
        return;
      }

      setFileToUpload(null);
      await reloadDetail();
      setSuccessMsg(isAr ? "تم رفع المستند الخاص." : "Belge yüklendi.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadDocument(docId: number) {
    setErrorMsg(null);
    const res = await fetch(
      `/api/shipments/${shipment.id}/documents?docId=${docId}`,
    );
    const data = (await res.json().catch(() => null)) as {
      ok?: boolean;
      signedUrl?: string;
      error?: { message?: string };
    } | null;
    if (!res.ok || !data?.ok || !data.signedUrl) {
      setErrorMsg(data?.error?.message ?? "Unable to generate download link.");
      return;
    }
    window.open(data.signedUrl, "_blank", "noopener,noreferrer");
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link
            href="/shipments"
            className="text-xs font-medium text-blue-700 hover:underline"
          >
            ← {dict.common.back}
          </Link>
          <h1 className="text-2xl font-bold text-slate-900 mt-1">
            {shipment.ref_code}
          </h1>
          <p className="text-sm text-slate-600">
            {shipment.origin_country} → {shipment.port_of_entry} →{" "}
            {shipment.destination_city}, {shipment.destination_country}
          </p>
        </div>
        <span className="rounded-full bg-slate-900 px-3 py-1 text-xs font-semibold text-white">
          {dict.stages[shipment.current_stage] ?? shipment.current_stage}
        </span>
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

      {/* 6-Stage Progress Bar */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-2.5">
          {SHIPMENT_STAGES.map((stage, idx) => {
            const reached = idx <= currentIdx;
            const current = idx === currentIdx;
            return (
              <div
                key={stage}
                className={`rounded-lg border px-2.5 py-2 text-xs leading-snug ${
                  current
                    ? "border-slate-900 bg-slate-900 text-white font-semibold"
                    : reached
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-slate-200 bg-slate-50 text-slate-500"
                }`}
              >
                <div className="opacity-70">{idx + 1}.</div>
                <div>{dict.stages[stage]}</div>
              </div>
            );
          })}
        </div>

        {/* Operational metadata */}
        <div className="mt-4 grid grid-cols-2 md:grid-cols-4 gap-3 text-xs border-t border-slate-100 pt-4">
          <div>
            <span className="text-slate-500">{isAr ? "البضاعة:" : "Yük:"}</span>{" "}
            <span className="font-medium text-slate-800">
              {shipment.goods_description}
            </span>
          </div>
          <div>
            <span className="text-slate-500">
              {isAr ? "الحاويات / الوزن:" : "Konteyner / Ağırlık:"}
            </span>{" "}
            <span className="font-medium text-slate-800">
              {shipment.containers} / {Number(shipment.weight_kg).toLocaleString()} kg
            </span>
          </div>
          <div>
            <span className="text-slate-500">{isAr ? "الناقل:" : "Taşıyıcı:"}</span>{" "}
            <span className="font-medium text-slate-800">
              {shipment.carrier_name ?? "—"}
            </span>
          </div>
          <div>
            <span className="text-slate-500">
              {isAr ? "المعبر:" : "Sınır Kapısı:"}
            </span>{" "}
            <span className="font-medium text-slate-800">
              {shipment.border_crossing ?? "—"}
            </span>
          </div>
        </div>

        {canWriteOps && nextStage && (
          <form
            onSubmit={handleAdvanceStage}
            className="mt-4 pt-4 border-t border-slate-100 flex flex-wrap items-end gap-3"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {isAr ? "المرحلة التالية" : "Sonraki Aşama"}
              </label>
              <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm font-medium">
                {dict.stages[nextStage]}
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {dict.common.date}
              </label>
              <input
                type="date"
                required
                value={eventDate}
                onChange={(e) => setEventDate(e.target.value)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex-1 min-w-[200px]">
              <label className="block text-xs font-medium text-slate-600 mb-1">
                {dict.common.notes}
              </label>
              <input
                type="text"
                value={stageNote}
                onChange={(e) => setStageNote(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
            >
              {isAr ? "ترقية المرحلة" : "Aşamayı İlerlet"}
            </button>
          </form>
        )}
      </div>

      {/* Finance Summary (only for Admin / Accountant / Ops Manager) */}
      {canViewFinancials && pnl && (
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">
              {isAr ? "إيرادات الشحنة (USD)" : "Sevkiyat Geliri (USD)"}
            </div>
            <div className="text-xl font-bold text-slate-900 mt-1">
              ${Number(pnl.revenue_usd).toFixed(2)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">
              {isAr ? "التكاليف المعتمدة (USD)" : "Onaylı Maliyet (USD)"}
            </div>
            <div className="text-xl font-bold text-slate-900 mt-1">
              ${Number(pnl.direct_cost_usd).toFixed(2)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">
              {isAr ? "الهامش الإجمالي (USD)" : "Brüt Marj (USD)"}
            </div>
            <div className="text-xl font-bold text-slate-900 mt-1">
              ${Number(pnl.gross_margin_usd).toFixed(2)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="text-xs text-slate-500">
              {isAr ? "الرصيد غير المحصل" : "Açık Alacak (USD)"}
            </div>
            <div className="text-xl font-bold text-slate-900 mt-1">
              ${Number(pnl.open_balance_usd).toFixed(2)}
            </div>
          </div>
        </div>
      )}

      {/* Stage Timeline & Notes */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-sm">
          <h2 className="text-sm font-semibold text-slate-800">
            {isAr ? "سجل المراحل" : "Aşama Geçmişi"}
          </h2>
          <div className="space-y-2 text-sm">
            {stageEvents.length === 0 ? (
              <div className="text-slate-500">{dict.common.noData}</div>
            ) : (
              stageEvents.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2 flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-medium text-slate-900">
                      #{ev.id} · {dict.stages[ev.stage] ?? ev.stage}
                      {ev.event_kind === "correction" && (
                        <span className="ms-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">
                          {isAr ? "تصحيح إداري" : "Düzeltme"}
                        </span>
                      )}
                    </div>
                    {(ev.note || ev.correction_reason) && (
                      <div className="text-xs text-slate-600 mt-0.5">
                        {ev.correction_reason ?? ev.note}
                      </div>
                    )}
                  </div>
                  <span className="text-xs text-slate-500">{ev.event_date}</span>
                </div>
              ))
            )}
          </div>

          {isAdmin && stageEvents.length > 0 && (
            <form
              onSubmit={handleAdminCorrection}
              className="pt-3 border-t border-slate-100 space-y-2"
            >
              <div className="text-xs font-semibold text-slate-700">
                {isAr
                  ? "تصحيح استثنائي للمرحلة (مدير النظام فقط)"
                  : "İstisnai Aşama Düzeltmesi (Sadece Sistem Yöneticisi)"}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={correctsEventId}
                  onChange={(e) => setCorrectsEventId(e.target.value)}
                  required
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                >
                  <option value="">
                    {isAr ? "اختر الحدث المصحح" : "Düzeltilecek Olay"}
                  </option>
                  {stageEvents.map((ev) => (
                    <option key={ev.id} value={ev.id}>
                      #{ev.id} ({dict.stages[ev.stage]})
                    </option>
                  ))}
                </select>
                <select
                  value={correctionStage}
                  onChange={(e) =>
                    setCorrectionStage(e.target.value as ShipmentStage)
                  }
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                >
                  {SHIPMENT_STAGES.map((st) => (
                    <option key={st} value={st}>
                      {dict.stages[st]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="date"
                  required
                  value={correctionDate}
                  onChange={(e) => setCorrectionDate(e.target.value)}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  required
                  value={correctionReason}
                  onChange={(e) => setCorrectionReason(e.target.value)}
                  placeholder={isAr ? "سبب التصحيح *" : "Düzeltme nedeni *"}
                  className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-900"
              >
                {isAr ? "تسجيل تصحيح" : "Düzeltme Kaydet"}
              </button>
            </form>
          )}
        </div>

        {/* Notes & Private Documents */}
        <div className="space-y-6">
          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-800">
              {isAr ? "ملاحظات الشحنة" : "Sevkiyat Notları"}
            </h2>
            {canWriteOps && (
              <form onSubmit={handleAddNote} className="flex gap-2">
                <input
                  type="text"
                  required
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder={
                    isAr ? "أضف ملاحظة تشغيلية..." : "Operasyonel not ekle..."
                  }
                  className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white"
                >
                  {isAr ? "إضافة" : "Ekle"}
                </button>
              </form>
            )}
            <div className="space-y-2 text-sm">
              {notes.length === 0 ? (
                <div className="text-slate-500">{dict.common.noData}</div>
              ) : (
                notes.map((n) => (
                  <div
                    key={n.id}
                    className="rounded-lg border border-slate-100 bg-slate-50 px-3 py-2"
                  >
                    <div className="text-slate-800">{n.content}</div>
                    <div className="text-xs text-slate-400 mt-1">
                      {new Date(n.created_at).toLocaleString()}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-800">
              {isAr
                ? "مستندات الشحنة الخاصة (PDF/JPG/PNG)"
                : "Özel Sevkiyat Belgeleri (PDF/JPG/PNG)"}
            </h2>
            {canWriteOps && (
              <form
                onSubmit={handleUploadDocument}
                className="flex flex-wrap items-center gap-2"
              >
                <input
                  type="text"
                  value={docType}
                  onChange={(e) => setDocType(e.target.value)}
                  placeholder={isAr ? "نوع المستند" : "Belge tipi"}
                  className="w-40 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                />
                <input
                  type="file"
                  accept="application/pdf,image/jpeg,image/png"
                  required
                  onChange={(e) => setFileToUpload(e.target.files?.[0] ?? null)}
                  className="text-xs"
                />
                <button
                  type="submit"
                  disabled={busy || !fileToUpload}
                  className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  {isAr ? "رفع المستند" : "Yükle"}
                </button>
              </form>
            )}
            <div className="space-y-2 text-sm">
              {documents.length === 0 ? (
                <div className="text-slate-500">{dict.common.noData}</div>
              ) : (
                documents.map((doc) => (
                  <div
                    key={doc.id}
                    className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-3 py-2"
                  >
                    <div>
                      <div className="font-medium text-slate-800">
                        {doc.file_name}
                      </div>
                      <div className="text-xs text-slate-500">
                        {doc.document_type ?? doc.mime_type} ·{" "}
                        {Math.round(doc.file_size_bytes / 1024)} KB
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleDownloadDocument(doc.id)}
                      className="text-xs font-medium text-blue-700 hover:underline"
                    >
                      {isAr ? "رابط مؤقت (5 د)" : "İndir (5 dk)"}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Invoices & Expenses linked to Shipment */}
      {(canViewFinancials || currentRole === "operations_employee") && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {canViewFinancials && (
            <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 shadow-sm">
              <h2 className="text-sm font-semibold text-slate-800">
                {isAr ? "فواتير الشحنة" : "Sevkiyat Faturaları"}
              </h2>
              {invoices.length === 0 ? (
                <div className="text-sm text-slate-500">
                  {dict.common.noData}
                </div>
              ) : (
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="px-2 py-2 text-start">Ref</th>
                      <th className="px-2 py-2 text-start">
                        {isAr ? "العميل" : "Müşteri"}
                      </th>
                      <th className="px-2 py-2 text-start">Net (USD)</th>
                      <th className="px-2 py-2 text-start">
                        {isAr ? "المتبقي" : "Bakiye"}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {invoices.map((inv) => (
                      <tr key={inv.sales_invoice_id}>
                        <td className="px-2 py-2 font-medium">
                          {inv.invoice_ref}
                        </td>
                        <td className="px-2 py-2">{inv.client_name}</td>
                        <td className="px-2 py-2">
                          ${Number(inv.net_invoiced_usd).toFixed(2)}
                        </td>
                        <td className="px-2 py-2">
                          ${Number(inv.balance_usd).toFixed(2)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3 shadow-sm">
            <h2 className="text-sm font-semibold text-slate-800">
              {canViewFinancials
                ? isAr
                  ? "مصاريف الشحنة"
                  : "Sevkiyat Masrafları"
                : isAr
                  ? "مصاريفي المقدمة لهذه الشحنة"
                  : "Bu Sevkiyat İçin Masraflarım"}
            </h2>
            {expenses.length === 0 ? (
              <div className="text-sm text-slate-500">{dict.common.noData}</div>
            ) : (
              <table className="w-full text-xs">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="px-2 py-2 text-start">Ref</th>
                    <th className="px-2 py-2 text-start">
                      {isAr ? "الفئة" : "Kategori"}
                    </th>
                    <th className="px-2 py-2 text-start">
                      {isAr ? "الأصل" : "Orijinal"}
                    </th>
                    {canViewFinancials && (
                      <th className="px-2 py-2 text-start">USD</th>
                    )}
                    <th className="px-2 py-2 text-start">
                      {dict.common.status}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {expenses.map((ex) => (
                    <tr key={ex.id}>
                      <td className="px-2 py-2 font-medium">
                        {ex.expense_ref}
                      </td>
                      <td className="px-2 py-2">{ex.category}</td>
                      <td className="px-2 py-2">
                        {Number(ex.amount_original).toFixed(2)} {ex.currency}
                      </td>
                      {canViewFinancials && (
                        <td className="px-2 py-2">
                          ${Number(ex.amount_usd ?? 0).toFixed(2)}
                        </td>
                      )}
                      <td className="px-2 py-2">{ex.approval_status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
