import type { Metadata } from "next";
import { NotFoundView } from "@/views/LegalViews";

export const metadata: Metadata = {
  title: "ページが見つかりません | insyokuten",
  robots: { index: false },
};

export default function NotFound() {
  return <NotFoundView locale="ja" />;
}
