# apps/marketing: insyokuten.jp public website

The public marketing site for the restaurant platform, sold as **insyokuten** by FORRES. It is a separate Next.js
app: no authentication, no restaurant data, no calls to the RMS API. "店舗ログイン / Restaurant login" is a plain
link to the existing RMS login (`NEXT_PUBLIC_RMS_LOGIN_URL`).

| Host (proposed, DNS not configured)          | What                                                 |
| -------------------------------------------- | ---------------------------------------------------- |
| `insyokuten.jp`                              | this app                                             |
| `app.insyokuten.jp`                          | the RMS (`apps/web`), staff login                    |
| `admin.insyokuten.jp`, `order.insyokuten.jp` | optional future RMS hostnames (not used by this app) |

## Pages

| Japanese (primary)   | English            | Notes                                                                          |
| -------------------- | ------------------ | ------------------------------------------------------------------------------ |
| `/`                  | `/en`              | Home: hero, problems, order flow, features, roles, plans, onboarding, FAQ, CTA |
| `/features`          | `/en/features`     | All eight features, with an in-page index                                      |
| `/pricing`           | `/en/pricing`      | Plan comparison, plus available and not-yet-scheduled features                 |
| `/how-it-works`      | `/en/how-it-works` | Onboarding steps, a working day, the order flow                                |
| `/contact`           | `/en/contact`      | Inquiry / demo form (`?topic=demo` preselects "demo")                          |
| `/privacy`, `/terms` | `/en/...`          | Structure only, marked pending, `noindex`                                      |
| `/credits`           | `/en/credits`      | Licences for the dish photos inside the screenshots                            |

Also `/sitemap.xml`, `/robots.txt`, `/api/inquiry` (POST), `icon.png`, `apple-icon.png` and `og.png`.

## Run

```sh
pnpm install
pnpm --filter @restaurant-platform/marketing dev        # http://localhost:3100
pnpm --filter @restaurant-platform/marketing typecheck
pnpm --filter @restaurant-platform/marketing test
pnpm --filter @restaurant-platform/marketing build
```

Environment: see [.env.example](.env.example). With no `INQUIRY_WEBHOOK_URL` the contact form validates and then
tells the visitor plainly that it is not accepting submissions yet. It never pretends a message was sent.

## Creative direction

**Concept: the real system, working.** The site sells an integrated flow, so it shows that flow on the actual
product: a hero composed from three live screens (POS tablet, kitchen display, guest phone) with the path of one
order, and a section that follows table A-3's 醤油ラーメン 「麺かため」 through six real screens. The tone is
editorial and restrained, like a good Japanese product catalogue: plain Japanese, numbered section kickers,
generous whitespace, and no badges or banners. See [docs/marketing-design-reference.md](../../docs/marketing-design-reference.md).

**Brand preserved.** Colours are the RMS tokens (`apps/web/src/app/globals.css`): brand red `#db020e`, ink
`#181d20`, greys `#3e454b`, `#5d646a`, `#dfe2e5` and `#f4f5f6`. The dark bands use the RMS's own kitchen-display
and sidebar ink. No new hues.

**Fonts.** Inter (self-hosted by `next/font`) for Latin and numerals, as in the RMS. Japanese uses each platform's
own Japanese UI font: Hiragino Sans (Apple), Noto Sans CJK JP (Android, the same design as the RMS's Noto Sans JP),
and BIZ UDPGothic / Yu Gothic / Meiryo (Windows). Loading Noto Sans JP as a web font was measured with
Lighthouse first: its ~120 unicode-range `@font-face` rules made a 100 KB render-blocking stylesheet, 99.9%
unused, and mobile performance was 60–67 with first paint over 5 s. With system fonts it is 95–98 with first
paint at 0.9 s.

### Design system (`src/app/globals.css`)

- **Type:** `.t-display` (34–64px), `.t-h2` (26–42px), `.t-h3` (19–23px), `.t-lead` (16–18px, line-height 2),
  `.t-kicker` (13px bold red). Body is 16px with line-height 1.9. Headings use `palt` (proportional kana).
  Line breaks follow Japanese phrases (`word-break: auto-phrase` in Chromium; normal CJK breaking elsewhere).
- **Layout:** `.wrap` (max 1240px; gutters 20 / 40px), a 12-column grid, `.section` (88–160px vertical rhythm),
  `.section-tight`.
- **Radius:** 10px controls, 12px cards (matches the RMS), 20px frames and panels, full for pills.
- **Buttons:** `.btn-primary` (red), `.btn-secondary` (outline), `.btn-dark`, with `.btn-lg`; 48–56px touch
  targets; press and arrow-nudge on hover.
- **Frames:** `.device-phone`, `.device-tablet`, `.device-display`, `.window` (browser), `.tile` (close-up crop).
  Plain ink bezels with no fake brand marks.
- **Motion:** a staggered hero entrance, device rise, the order-path dot, hover lift and zoom, an underline draw,
  and the accordion and tab transitions. No scroll-triggered animation. Everything is disabled under
  `prefers-reduced-motion`.
- **Breakpoints:** 640 / 768 / 1024 / 1280. Checked at 320, 390, 768, 1024 and 1440.

Component classes live in `@layer components`, so Tailwind utilities override them. An unlayered class would beat
utilities in Tailwind v4.

## Structure

```
src/
  app/(ja)/…            Japanese routes + root layout (<html lang="ja">)
  app/(en)/en/…         English routes + root layout (<html lang="en">)
  app/api/inquiry/      POST handler (validation, rate limit, webhook)
  app/sitemap.ts, robots.ts, icon.png, apple-icon.png
  components/           Header, Footer, Device frames, PlanTable, Faq, InquiryForm, home/* sections
  views/                One component per page, shared by both languages
  content/ja.ts, en.ts  All copy (typed; en must match ja's shape)
  content/screens.ts    Screenshot registry with JA/EN alt text
  content/credits.ts    Dish photo licences
  lib/                  site config, SEO/JSON-LD, inquiry logic (+ tests), fonts
public/product/         Real RMS screenshots and crops
public/og.png           Open Graph image
```

## Screenshots

Every product image is a screenshot of the running RMS (`apps/web` + `apps/api` + `apps/worker`) on a separate
local demo database (`rp_marketing_demo`, seeded with `db:seed`), so the developer database was not touched:

- The brand was set to `insyokuten` with short mark `飲`, the store renamed `デモ食堂` (a clearly fictional demo),
  staff display names set to role names, and floor zones given Japanese names.
- Six menu items got openly licensed photos uploaded through the real menu editor. The storefront got a
  description and a cover photo through the real storefront settings.
- Lunch (11:00–15:00) and dinner (17:00–23:00) menus were created in **Menus & Times**. Guest orders were placed
  through the table QR pages (A-1, A-3, A-6, C-2), kitchen and floor actions were done in their screens, and
  one pickup and one delivery order went through the online ordering page.
- Captured with headless Chrome at 2× (phones 390×844, tablet 1180×820, kitchen 1280×800, desktop
  1440×900). Journey crops cut with `sharp`.

To refresh after UI changes, repeat that sequence and keep the file names. The image optimizer caches by URL, so
renamed or replaced files need a new build (or `rm -rf .next/cache/images` in dev).

## Security

- Separate app and image. No session, no cookies, no RMS secrets, no database access.
- `/api/inquiry`: same-origin check, JSON only, 10 KB body cap, a strict zod schema, a honeypot plus minimum
  fill time, per-IP and global rate limits (in-memory per instance: put a WAF or shared limiter in front for strict
  global limits), and an HTTPS-only webhook with an optional HMAC signature. Bots get a silent 200.
- Headers: CSP (`default-src 'self'`, `frame-ancestors 'none'`, `form-action 'self'`), HSTS in production,
  nosniff, `X-Frame-Options: DENY`, a strict referrer policy, `X-Powered-By` off.
- The login URL is validated (https, or http on localhost only) so a bad env value cannot produce a
  `javascript:` link.
- White label: no developer name anywhere in the app, metadata or assets. Run `pnpm check:brand` with the CI
  denylist.

## Pending FORRES approval

| Item                                         | Current state                                                                                                                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Logo / wordmark                              | **Temporary:** the RMS brand tile (`飲` in a red rounded square) plus "insyokuten" set in Inter. Replace `components/Logo.tsx`, `src/app/icon.png`, `apple-icon.png` and `public/og.png`. |
| Customer prices                              | Not published ("お問い合わせください").                                                                                                                                                   |
| Premium plan contents                        | Shown as "Standard + additions being finalized".                                                                                                                                          |
| Company information (name, address, contact) | Not shown. The footer says only that the service is provided by FORRES.                                                                                                                   |
| Privacy policy, terms                        | Structure only, marked pending, `noindex`. Include 特定商取引法 if required.                                                                                                              |
| Inquiry destination                          | `INQUIRY_WEBHOOK_URL` (CRM, ticketing or an email relay) to be chosen.                                                                                                                    |
| Restaurant photography                       | None used. A short shoot of a real customer restaurant (counter, tables with QR, kitchen screen) would strengthen the hero and CTA.                                                       |
| Domain and DNS                               | `insyokuten.jp` and `app.insyokuten.jp` are assumed, not verified.                                                                                                                        |

## Deploy

1. Build the image with the public URLs for the environment:
   `docker build -f infra/docker/marketing.Dockerfile --build-arg NEXT_PUBLIC_SITE_URL=https://insyokuten.jp --build-arg NEXT_PUBLIC_RMS_LOGIN_URL=https://app.insyokuten.jp/login -t restaurant-platform/marketing:<sha> .`
2. Run it behind the load balancer / CDN on port 3100 with `SITE_ENV=production` (production only),
   `TRUST_PROXY=1`, `INQUIRY_WEBHOOK_URL` and `INQUIRY_WEBHOOK_SECRET` from the secret manager.
3. Route `insyokuten.jp` (and `www`, redirected) to it, and `app.insyokuten.jp` to the RMS web service. No
   DNS, TLS or infrastructure changes have been made.
4. Cache `/_next/static/*` immutably at the CDN. HTML can be cached briefly; every page is static except
   `/api/inquiry`.

## Limitations

- Dish photos in the screenshots are licensed stock (credited at `/credits`), not a customer's food.
- Japanese line breaking by phrase works in Chromium. Safari and Firefox use normal CJK rules, which are
  readable but may break inside a word.
- The in-memory rate limit is per instance.
- English pages show the Japanese UI in the screenshots (the RMS supports English; screenshots were taken in
  Japanese).
