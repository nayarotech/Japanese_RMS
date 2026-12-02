"use client";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { AppShell } from "../../components/AppShell";
import { StepUpProvider } from "../../components/StepUp";
import { Spinner } from "../../components/ui";
import { SessionProvider } from "../../lib/session";

export default function ConsoleLayout({ children }: { children: ReactNode }) {
  const t = useTranslations("common");
  return (
    <SessionProvider
      fallback={
        <div className="flex min-h-full items-center justify-center">
          <Spinner label={t("loading")} />
        </div>
      }
    >
      <StepUpProvider>
        <AppShell>{children}</AppShell>
      </StepUpProvider>
    </SessionProvider>
  );
}
