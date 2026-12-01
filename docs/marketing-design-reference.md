# Marketing site: design reference analysis

Reference study for the insyokuten.jp marketing site (`apps/marketing`). Done on 2026-11-30, before the
design was set.

## How the references were studied

| Reference                                                      | Method                                                              | Limits                                                                                                                                                   |
| -------------------------------------------------------------- | ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| funfo.jp (+ its pricing page)                                  | Page text and structure fetched; desktop screenshot at 1440×900     | Scripted scrolling did not move the page, so only the first screen was captured visually. Typography and colours come from the screenshot, not from CSS. |
| airregi.jp                                                     | Page text fetched; four screenshots at 1440×900                     | Product images were readable only as alt text in the text fetch.                                                                                         |
| squareup.com/jp/ja (home + restaurant POS page)                | Text of both pages fetched; four screenshots of the restaurant page | The home page fetch was truncated. A region-selection modal covered the screenshots, so composition was judged around it.                                |
| smaregi.jp                                                     | Page text fetched; four screenshots at 1440×900                     | None.                                                                                                                                                    |
| Dribbble (SaaS landing, restaurant website searches), Awwwards | **Not inspected.**                                                  | These are search and gallery pages; they were not opened in this pass. Nothing below is attributed to them.                                              |

No source code, copy, illustrations, logos or layouts were copied. Quotes below are short and only record each
site's tone.

## funfo.jp (primary reference)

1. **What works.** It shows a working restaurant first: a photo mosaic of staff and guests using the phone and
   tablet, next to a short headline and two actions. Product benefits are concrete (an iPad and a phone, mobile
   order, POS). The nav separates the two product lines (モバイルオーダー, POSレジ・店舗運営) and keeps 店舗ログイン and
   アカウント作成 as distinct buttons.
2. **Patterns worth adapting.** Two kinds of login and sign-up action kept apart in the header. Feature rows
   that pair one screen with one benefit. Pricing on its own page with plans side by side.
3. **How features are presented.** Alternating image-and-text rows, one per feature (video menu, intuitive
   operation, LINE friends). There are no step diagrams of the whole order flow.
4. **What to avoid.** A customer-logo wall and large claims backed by footnotes (「10,000店舗以上」, a sales
   uplift percentage). The free-signup CTA repeats about five times. A floating chat bubble covers content.
   Plan names are hard to tell apart, and there are small copy errors.
5. **What it means for us.** Lead with the product in use, but use our real screens instead of lifestyle
   photography we do not have. Show the whole order flow, which funfo does not. Make no numeric claims, because
   none are verified. Use one primary action (デモを申し込む) and keep 店舗ログイン visually secondary.

## AirREGI

1. **What works.** Very clear category headline (「0円でカンタンに使える POSレジアプリ」). A real register
   photographed with its peripherals. Four onboarding steps.
2. **Patterns worth adapting.** In-page anchor tabs under the hero (選ばれる理由, 導入の流れ, 導入の相談). A numbered
   onboarding section.
3. **How features are presented.** Six alternating image and text blocks with device screenshots, a nine-icon
   function grid, and industry cards.
4. **What to avoid.** No.1 badges and award seals in the hero, campaign banners, and repeated motifs
   (「誰でもカンタンに」 several times). A sticky bottom bar of CTAs. Many caveats behind 「0円」.
5. **What it means for us.** Keep a numbered onboarding section, honest about the current process (FORRES
   creates the account). No badges, banners or sticky CTA bars.

## Square Japan

1. **What works.** Restraint: one product on a plain ground, short です/ます headings, one primary action plus a
   quiet secondary link. The restaurant page groups tools by job (POS, KDS, online ordering).
2. **Patterns worth adapting.** One clear primary CTA with a text-link secondary. A single "tools working
   together" message (「すべてのツールが連携しているので…」) that matches our integrated product.
3. **How features are presented.** Product tabs with a device image and a checklist. A separate KDS mention.
   Hardware shown one product per tile.
4. **What to avoid.** Footnote-heavy pricing, dated campaign banners, a region modal on load, and
   machine-translated text.
5. **What it means for us.** A restrained composition, a near-white ground, and the product as the hero.
   Feature copy as short checklists. A plan comparison with no asterisks: what is not available is stated
   plainly.

## Smaregi

1. **What works.** Professional information architecture: features by category, industry entry points, plan
   comparison, support, and three CTAs at different commitment levels (資料ダウンロード, オンライン相談, ショールーム予約).
2. **Patterns worth adapting.** "What happens after you contact us" reassurance. A plan comparison that names
   what each plan adds.
3. **How features are presented.** Category pages, a device in hand, and numbered reasons (選ばれる３つの理由).
4. **What to avoid.** A dense mega-menu, a celebrity hero, several competing No.1 claims, and footnote-only
   device limits.
5. **What it means for us.** Explain what happens after the inquiry on the contact page. Use one commitment
   level (a demo request), since there is no brochure or showroom to offer.

## Summary: what insyokuten.jp does differently

- **The real product is the hero.** Every visual is a screenshot of the running RMS (the demo store "デモ食堂"),
  never a mock-up or stock photo of someone else's product.
- **One order, followed end to end.** The 注文の流れ section tracks table A-3's 醤油ラーメン 「麺かため」 from the QR
  scan through the kitchen ticket and the floor phone to checkout, on real screens. None of the references
  shows the integrated flow this way.
- **Editorial restraint instead of banners.** No badges, No.1 claims, logo walls, campaign banners, chat bubbles
  or sticky CTA bars. A typographic hierarchy: numbered section kickers, generous whitespace, and Japanese
  phrase-aware line breaking.
- **The RMS brand, not the references' colours.** The red, ink and grey tokens come from the product, and the dark
  bands use the product's own kitchen-display ink.
- **Honest commercial content.** Plans list only implemented features. Premium says its additions are being
  finalized. Pricing is "contact us". Self-registration, card payments and external integrations are stated
  as not available.
