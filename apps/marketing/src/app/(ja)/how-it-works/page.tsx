import { pageMetadata } from "@/lib/seo";
import { HowView } from "@/views/HowView";

const L = "ja";
export const metadata = pageMetadata(L, "how");

export default function Page() {
  return <HowView locale={L} />;
}
