import Link from "next/link";
import { PageHeader } from "@/components/PageHeader";
import { getDictionary } from "@/content";
import { photoCredits } from "@/content/credits";
import { localePath, type Locale } from "@/lib/site";

/**
 * Privacy policy and terms: structure only. No legal text is invented; every section is marked as pending until
 * FORRES supplies approved wording. These pages are excluded from search indexing (see lib/seo.ts).
 */
export function LegalView({ locale, kind }: { locale: Locale; kind: "privacy" | "terms" }) {
  const t = getDictionary(locale);
  const sections = kind === "privacy" ? t.legal.privacySections : t.legal.termsSections;
  return (
    <>
      <PageHeader title={t.meta[kind].title} />
      <section className="section-tight bg-white">
        <div className="wrap max-w-3xl">
          <div role="note" className="rounded-[12px] border border-brand/25 bg-brand-tint p-6">
            <p className="text-[15px] font-bold text-brand-dark">{t.legal.pendingTitle}</p>
            <p className="mt-2 text-[14.5px] leading-[1.9] text-ink-2">{t.legal.pendingBody}</p>
          </div>
          <ol className="mt-12 grid gap-0">
            {sections.map((s, i) => (
              <li key={s} className="border-b border-line py-7">
                <h2 className="text-[18px] font-bold">
                  <span className="t-num mr-3 text-muted">{i + 1}.</span>
                  {s}
                </h2>
                <p className="mt-2 text-[14.5px] text-muted">{t.legal.pendingSection}</p>
              </li>
            ))}
          </ol>
        </div>
      </section>
    </>
  );
}

export function CreditsView({ locale }: { locale: Locale }) {
  const t = getDictionary(locale);
  const c = t.creditsPage;
  return (
    <>
      <PageHeader title={c.title} lead={c.lead} />
      <section className="section-tight bg-white">
        <div className="wrap max-w-4xl">
          <div className="-mx-5 overflow-x-auto px-5">
            <table className="w-full min-w-[640px] text-left text-[14px]">
              <thead>
                <tr className="border-b border-ink text-[12.5px] text-muted">
                  <th scope="col" className="py-3 pr-4 font-medium">
                    {c.columns.dish}
                  </th>
                  <th scope="col" className="py-3 pr-4 font-medium">
                    {c.columns.author}
                  </th>
                  <th scope="col" className="py-3 pr-4 font-medium">
                    {c.columns.license}
                  </th>
                  <th scope="col" className="py-3 font-medium">
                    {c.columns.source}
                  </th>
                </tr>
              </thead>
              <tbody>
                {photoCredits.map((p) => (
                  <tr key={p.source} className="border-b border-line">
                    <th scope="row" className="py-4 pr-4 font-bold">
                      {p.dish[locale]}
                    </th>
                    <td className="py-4 pr-4">{p.author}</td>
                    <td className="py-4 pr-4">
                      <a
                        href={p.licenseUrl}
                        className="underline decoration-line underline-offset-4 hover:decoration-ink"
                        rel="license noopener"
                        target="_blank"
                      >
                        {p.license}
                      </a>
                    </td>
                    <td className="py-4">
                      <a
                        href={p.source}
                        className="underline decoration-line underline-offset-4 hover:decoration-ink"
                        rel="noopener"
                        target="_blank"
                      >
                        Wikimedia Commons
                      </a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-6 text-[13px] text-muted">{c.note}</p>
          <Link href={localePath(locale, "/")} className="btn btn-secondary mt-12">
            {t.common.backHome}
          </Link>
        </div>
      </section>
    </>
  );
}

export function NotFoundView({ locale }: { locale: Locale }) {
  const t = getDictionary(locale);
  return (
    <section className="bg-white">
      <div className="wrap flex min-h-[60svh] flex-col items-start justify-center py-24">
        <p className="t-num text-[64px] font-bold leading-none text-line">404</p>
        <h1 className="t-h2 mt-6">{t.notFound.title}</h1>
        <p className="t-lead mt-4">{t.notFound.body}</p>
        <Link href={localePath(locale, "/")} className="btn btn-dark mt-10">
          {t.common.backHome}
        </Link>
      </div>
    </section>
  );
}
