import type { Metadata } from "next";
import type { ReactNode } from "react";

// One-time link pages: never indexed, never leak the page URL to other sites.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ResetPasswordLayout({ children }: { children: ReactNode }) {
  return children;
}
