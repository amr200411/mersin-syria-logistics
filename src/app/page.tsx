import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireAuth } from "@/lib/auth/guards";

async function RootRedirectGate() {
  let target = "/login";
  try {
    const ctx = await requireAuth({ allowUnverifiedMfa: true });
    target = ctx.mfaSatisfied ? "/dashboard" : "/mfa";
  } catch {
    target = "/login";
  }
  return redirect(target);
}

export default function HomePage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
          Loading...
        </div>
      }
    >
      <RootRedirectGate />
    </Suspense>
  );
}
