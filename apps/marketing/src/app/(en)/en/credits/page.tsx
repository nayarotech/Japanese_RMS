import { pageMetadata } from "@/lib/seo";
import { CreditsView } from "@/views/LegalViews";

const L = "en";
export const metadata = pageMetadata(L, "credits");

export default function Page() {
  return <CreditsView locale={L} />;
}
