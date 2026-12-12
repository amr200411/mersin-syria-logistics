import { redirect } from "next/navigation";
import { Suspense } from "react";
import { MfaClient } from "@/components/MfaClient";
import { requireAuth } from "@/lib/auth/guards";

async function MfaGate() {
  let ctx;
  try {
    ctx = await requireAuth({ allowUnverifiedMfa: true });
  } catch {
    redirect("/login");
  }

  if (ctx.mfaSatisfied) {
    redirect("/dashboard");
  }

  return (
    <MfaClient
      email={ctx.email}
      role={ctx.role}
      preferredLanguage={ctx.profile.preferred_language}
      mfaStatus={ctx.mfaStatus}
      initialFactors={ctx.totpFactors}
    />
  );
}

export default function MfaPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
          Loading...
        </div>
      }
    >
      <MfaGate />
    </Suspense>
  );
}
