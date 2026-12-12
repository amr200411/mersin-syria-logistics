import { redirect } from "next/navigation";
import { Suspense } from "react";
import { LoginForm } from "@/components/LoginForm";
import { requireAuth } from "@/lib/auth/guards";

async function LoginGate() {
  let redirectTo: string | null = null;
  try {
    const ctx = await requireAuth({ allowUnverifiedMfa: true });
    redirectTo = ctx.mfaSatisfied ? "/dashboard" : "/mfa";
  } catch {
    redirectTo = null;
  }

  if (redirectTo) {
    redirect(redirectTo);
  }

  return <LoginForm />;
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">
          Loading...
        </div>
      }
    >
      <LoginGate />
    </Suspense>
  );
}
