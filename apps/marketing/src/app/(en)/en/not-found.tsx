import type { Metadata } from "next";
import { NotFoundView } from "@/views/LegalViews";

export const metadata: Metadata = {
  title: "Page not found | insyokuten",
  robots: { index: false },
};

export default function NotFound() {
  return <NotFoundView locale="en" />;
}
