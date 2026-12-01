import { pageMetadata } from "@/lib/seo";
import { FeaturesView } from "@/views/FeaturesView";

const L = "ja";
export const metadata = pageMetadata(L, "features");

export default function Page() {
  return <FeaturesView locale={L} />;
}
