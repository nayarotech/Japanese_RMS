import { LoginIcon } from "@/components/Icons";
import { InquiryForm } from "@/components/InquiryForm";
import { PageHeader } from "@/components/PageHeader";
import { getDictionary } from "@/content";
import { RMS_LOGIN_URL, type Locale } from "@/lib/site";

export function ContactView({ locale }: { locale: Locale }) {
  const t = getDictionary(locale);
  const c = t.contactPage;
  return (
    <>
      <PageHeader kicker={t.nav.contact} title={c.title} lead={c.lead} />
      <section className="section-tight bg-white">
        <div className="wrap grid gap-14 lg:grid-cols-12 lg:gap-10">
          <div className="relative lg:col-span-7">
            <h2 className="sr-only">{c.form.legend}</h2>
            <InquiryForm locale={locale} t={c.form} />
          </div>
          <aside className="lg:col-span-4 lg:col-start-9">
            <div className="rounded-[20px] bg-canvas p-8">
              <h2 className="text-[15px] font-bold">{c.nextTitle}</h2>
              <ol className="mt-5 grid gap-5">
                {c.next.map((step, i) => (
                  <li key={step} className="flex gap-4 text-[14.5px] leading-[1.85] text-ink-2">
                    <span className="t-num grid size-7 shrink-0 place-items-center rounded-full bg-white text-[12.5px] font-bold text-brand shadow-[0_0_0_1px_var(--color-line)]">
                      {i + 1}
                    </span>
                    {step}
                  </li>
                ))}
              </ol>
            </div>
            <div className="mt-5 rounded-[20px] border border-line p-8">
              <h2 className="text-[15px] font-bold">{c.existingTitle}</h2>
              <p className="mt-2 text-[14px] leading-[1.85] text-ink-2">{c.existingBody}</p>
              <a href={RMS_LOGIN_URL} className="btn btn-dark mt-5 w-full">
                <LoginIcon />
                {t.common.login}
              </a>
            </div>
          </aside>
        </div>
      </section>
    </>
  );
}
