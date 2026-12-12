import { Suspense, type ReactNode } from "react";
import { AuthenticatedLayoutGate } from "@/components/AuthenticatedLayoutGate";

export default function ProtectedAppLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-slate-50 text-sm text-slate-500">
          Loading...
        </div>
      }
    >
      <AuthenticatedLayoutGate>{children}</AuthenticatedLayoutGate>
    </Suspense>
  );
}
