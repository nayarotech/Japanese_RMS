/**
 * Admin live preview of the table-QR screen (rendered inside a phone frame on the admin menu page). Staff session
 * required (the data comes from GET /menu/customer-preview). Language is chosen by `?lang=` so switching it in the
 * preview never changes the admin's own language. Static segment: real QR tokens are 22+ characters.
 */
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";
import { PreviewScreen } from "./PreviewScreen";

export const dynamic = "force-dynamic";

const PASS = ["date", "time", "hidden", "planId"] as const;

export default async function CustomerPreviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const lang = sp["lang"] === "en" || sp["lang"] === "ja" ? sp["lang"] : await getLocale();
  const messages = (
    (await import(`../../../i18n/messages/${lang}.json`)) as {
      default: Record<string, unknown>;
    }
  ).default;
  const query = new URLSearchParams();
  for (const k of PASS) {
    const v = sp[k];
    if (typeof v === "string" && v) query.set(k, v);
  }
  return (
    <NextIntlClientProvider locale={lang} messages={messages} timeZone="Asia/Tokyo">
      <div lang={lang}>
        <PreviewScreen query={query.toString()} />
      </div>
    </NextIntlClientProvider>
  );
}
