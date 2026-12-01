import { pageMetadata } from "@/lib/seo";
import { ContactView } from "@/views/ContactView";

const L = "ja";
export const metadata = pageMetadata(L, "contact");

export default function Page() {
  return <ContactView locale={L} />;
}
