import type { ReactNode } from "react";
import { getDictionary } from "@/content";
import { inter } from "@/lib/fonts";
import { jsonLd } from "@/lib/seo";
import { RMS_LOGIN_URL, type Locale } from "@/lib/site";
import { Footer } from "./Footer";
import { Header } from "./Header";

/** The <html> document for one language. Each language has its own root layout so `lang` is correct per page. */
export function SiteShell({ locale, children }: { locale: Locale; children: ReactNode }) {
  const t = getDictionary(locale);
  return (
    <html lang={locale} className={inter.variable}>
      <body>
        <Header locale={locale} t={{ nav: t.nav, common: t.common }} loginUrl={RMS_LOGIN_URL} />
        <main id="main" tabIndex={-1} className="outline-none">
          {children}
        </main>
        <Footer locale={locale} t={t} loginUrl={RMS_LOGIN_URL} />
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: jsonLd(locale) }} />
      </body>
    </html>
  );
}
