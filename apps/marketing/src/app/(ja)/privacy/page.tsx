import { pageMetadata } from "@/lib/seo";
import { LegalView } from "@/views/LegalViews";

const L = "ja";
export const metadata = pageMetadata(L, "privacy");

export default function Page() {
  return <LegalView locale={L} kind="privacy" />;
}
