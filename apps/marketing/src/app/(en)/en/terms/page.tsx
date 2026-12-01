import { pageMetadata } from "@/lib/seo";
import { LegalView } from "@/views/LegalViews";

const L = "en";
export const metadata = pageMetadata(L, "terms");

export default function Page() {
  return <LegalView locale={L} kind="terms" />;
}
