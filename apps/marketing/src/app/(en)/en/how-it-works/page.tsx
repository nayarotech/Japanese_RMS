import { pageMetadata } from "@/lib/seo";
import { HowView } from "@/views/HowView";

const L = "en";
export const metadata = pageMetadata(L, "how");

export default function Page() {
  return <HowView locale={L} />;
}
