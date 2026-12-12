"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import type { AppRole, PreferredLanguage } from "@/lib/auth/roles";
import type { MfaFactorSummary, MfaStatus } from "@/lib/auth/session";
import { getDictionary, getDirection } from "@/lib/i18n";

interface MfaClientProps {
  email: string;
  role: AppRole;
  preferredLanguage: PreferredLanguage;
  mfaStatus: MfaStatus;
  initialFactors: MfaFactorSummary[];
}

export function MfaClient({
  email,
  role,
  preferredLanguage,
  mfaStatus,
  initialFactors,
}: MfaClientProps) {
  const router = useRouter();
  const dict = getDictionary(preferredLanguage);
  const dir = getDirection(preferredLanguage);

  const verifiedFactor = initialFactors.find((f) => f.status === "verified");
  const unverifiedFactor = initialFactors.find((f) => f.status === "unverified");

  const [factorId, setFactorId] = useState<string>(
    verifiedFactor?.id ?? unverifiedFactor?.id ?? "",
  );
  const [qrCode, setQrCode] = useState<string | null>(null);
  const [manualSecret, setManualSecret] = useState<string | null>(null);
  const [showSecret, setShowSecret] = useState(false);
  const [isEnrollmentVerify, setIsEnrollmentVerify] = useState<boolean>(
    mfaStatus === "enrollment_required" && !verifiedFactor,
  );
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  async function handleEnroll() {
    setErrorMessage(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/mfa/enroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ friendlyName: "Authenticator App" }),
      });

      const data = (await res.json().catch(() => null)) as {
        ok?: boolean;
        factor?: { factorId: string; qrCode: string; secret: string };
        error?: { message?: string };
      } | null;

      if (!res.ok || !data?.ok || !data.factor) {
        setErrorMessage(data?.error?.message ?? "Unable to enroll TOTP factor.");
        return;
      }

      setFactorId(data.factor.factorId);
      setQrCode(data.factor.qrCode);
      setManualSecret(data.factor.secret);
      setIsEnrollmentVerify(true);
    } catch {
      setErrorMessage("Network error during MFA enrollment.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerify(e: FormEvent) {
    e.preventDefault();
    if (!factorId) {
      setErrorMessage("Generate a TOTP QR code first.");
      return;
    }

    setErrorMessage(null);
    setBusy(true);

    try {
      let challengeId: string | undefined;
      if (isEnrollmentVerify) {
        const chRes = await fetch("/api/auth/mfa/challenge", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ factorId }),
        });
        const chData = (await chRes.json().catch(() => null)) as {
          ok?: boolean;
          challenge?: { challengeId: string };
          error?: { message?: string };
        } | null;

        if (!chRes.ok || !chData?.ok || !chData.challenge?.challengeId) {
          setErrorMessage(
            chData?.error?.message ?? "Failed to create MFA challenge.",
          );
          return;
        }
        challengeId = chData.challenge.challengeId;
      }

      const verRes = await fetch("/api/auth/mfa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          factorId,
          code: code.trim(),
          ...(challengeId ? { challengeId } : {}),
        }),
      });

      const verData = (await verRes.json().catch(() => null)) as {
        ok?: boolean;
        aal?: string;
        mfaSatisfied?: boolean;
        error?: { message?: string };
      } | null;

      if (!verRes.ok || !verData?.ok || verData.aal !== "aal2") {
        setErrorMessage(
          verData?.error?.message ?? "Invalid or expired verification code.",
        );
        return;
      }

      setQrCode(null);
      setManualSecret(null);
      router.push("/dashboard");
      router.refresh();
    } catch {
      setErrorMessage("Network error while verifying TOTP code.");
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    setBusy(true);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope: "local" }),
      });
      router.push("/login");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const needsQrGeneration = !verifiedFactor && !qrCode;

  return (
    <div
      dir={dir}
      lang={preferredLanguage}
      className="min-h-screen flex items-center justify-center bg-slate-100 px-4 py-12"
    >
      <div className="w-full max-w-md rounded-xl bg-white shadow-sm border border-slate-200 p-8 space-y-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h1 className="text-lg font-bold text-slate-900">{dict.mfaTitle}</h1>
            <p className="text-xs text-slate-500 mt-1">
              {email} · {dict.roles[role]}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={handleSignOut}
            className="text-xs text-slate-600 hover:text-slate-900 underline cursor-pointer"
          >
            {dict.signOut}
          </button>
        </div>

        <div className="rounded-md bg-sky-50 border border-sky-200 p-3 text-sm text-sky-900">
          <div className="font-semibold">
            {verifiedFactor ? dict.mfaVerifyTitle : dict.mfaEnrollTitle}
          </div>
          <div className="text-xs mt-1 text-sky-800">
            {verifiedFactor ? dict.mfaVerifyDesc : dict.mfaEnrollDesc}
          </div>
        </div>

        {errorMessage && (
          <div className="rounded-md bg-rose-50 border border-rose-200 px-3 py-2 text-sm text-rose-800">
            {errorMessage}
          </div>
        )}

        {needsQrGeneration && (
          <button
            type="button"
            disabled={busy}
            onClick={handleEnroll}
            className="w-full rounded-md bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50 cursor-pointer"
          >
            {dict.generateQr}
          </button>
        )}

        {qrCode && (
          <div className="flex flex-col items-center gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={qrCode}
              alt="TOTP QR Code"
              className="w-48 h-48 bg-white p-2 rounded border border-slate-200"
            />
            {manualSecret && (
              <div className="text-center">
                <button
                  type="button"
                  onClick={() => setShowSecret((v) => !v)}
                  className="text-xs text-sky-700 underline cursor-pointer"
                >
                  {showSecret
                    ? preferredLanguage === "ar"
                      ? "إخفاء المفتاح اليدوي"
                      : "Kurulum anahtarını gizle"
                    : preferredLanguage === "ar"
                      ? "عرض مفتاح الإعداد اليدوي"
                      : "Kurulum anahtarını göster"}
                </button>
                {showSecret && (
                  <div className="mt-1 font-mono text-xs bg-white px-2 py-1 rounded border border-slate-200 select-all">
                    {manualSecret}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {(verifiedFactor || qrCode || unverifiedFactor) && (
          <form onSubmit={handleVerify} className="space-y-4">
            <div>
              <label
                htmlFor="totp-code"
                className="block text-sm font-medium text-slate-700 mb-1"
              >
                {dict.totpCodeLabel}
              </label>
              <input
                id="totp-code"
                type="text"
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                required
                autoComplete="one-time-code"
                placeholder="123456"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm font-mono tracking-widest focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
              />
            </div>

            <button
              type="submit"
              disabled={busy || !factorId}
              className="w-full rounded-md bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 disabled:opacity-50 cursor-pointer"
            >
              {busy ? dict.verifying : dict.verifyCode}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
