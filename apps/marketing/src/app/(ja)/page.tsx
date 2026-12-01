import { pageMetadata } from "@/lib/seo";
import { HomeView } from "@/views/HomeView";

const L = "ja";
export const metadata = pageMetadata(L, "home");

export default function Page() {
  return <HomeView locale={L} />;
}
