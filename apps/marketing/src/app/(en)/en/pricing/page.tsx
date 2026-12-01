import { pageMetadata } from "@/lib/seo";
import { PricingView } from "@/views/PricingView";

const L = "en";
export const metadata = pageMetadata(L, "pricing");

export default function Page() {
  return <PricingView locale={L} />;
}
