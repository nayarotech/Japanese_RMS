# 05 — Delivery address validation assessment

## Current provider (verified in code)

| Item                         | Finding                                                                                                                                                                                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Port                         | `Geocoder` interface in [integrations/geocoding.ts](../../apps/api/src/modules/integrations/geocoding.ts): `geocode(query) → {lat, lng, precision} or null`; provider failure throws `GeocodingUnavailableError`                        |
| Adapters                     | `disabled` (default) and `static_demo` (5 hard-coded Tokyo postal-code centroids). **No real provider exists.**                                                                                                                         |
| Config                       | `GEOCODER_PROVIDER` enum is `disabled \| static_demo` only; `GEOCODER_TIMEOUT_MS` (default 3000)                                                                                                                                        |
| Is `static_demo` still used? | **Yes, locally.** The repository's `.env.example` and local `.env` set `GEOCODER_PROVIDER=static_demo`. The seed and integration tests use it.                                                                                          |
| Production protection        | `loadConfig` refuses `static_demo` when `APP_ENV` is `staging` or `production`. This was verified by reading the code, and **there is no test**. It is **bypassed if `APP_ENV` is unset**, because the default is `development` (B-10). |
| Can delivery go live today?  | **No.** With `disabled`, `verifyAddress` returns 409 `delivery_unavailable`, `availability()` hides delivery when the geocoder is disabled, and pickup is unaffected. This is correct fail-closed behaviour.                            |
| Timeout                      | `withTimeout` wraps the provider; a timeout maps to 503 `geocoding_unavailable`, never "not found"                                                                                                                                      |
| Server authority             | The browser never sends coordinates, fees, distance or validation flags. `SubmitBody` is a strict object, and the fee and total are recomputed in the order transaction from the server-geocoded address and the current tiers.         |
| Eligibility                  | Straight-line (haversine) distance store → address; smallest covering tier gives the fee and minimum; outside the largest tier gives 422 `outside_delivery_area`                                                                        |
| Ordering of checks           | `precheck` (store enabled, open, entitled) runs **before** geocoding, so closed or paused stores never trigger provider calls. Geocoding runs outside DB transactions.                                                                  |

## Security weaknesses

| #   | Weakness                                                                                                                                                                                                                                           | Severity (when a paid provider is enabled) |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| W1  | `ACCEPTED_PRECISION` includes **`postal_code`**. A Japanese 7-digit postal code can cover a large area outside cities, so a postal-code centroid can be well off the real address. The result can be a wrong fee or wrong in/out-of-area decision. | High (correctness, money)                  |
| W2  | **No server-issued quote.** `POST /quote` geocodes, and `POST /orders` geocodes again. Every address edit and every quote refresh is a paid call. There is no reference tying a submission to a validated address.                                 | High (cost)                                |
| W3  | Quote rate limit is 60/min **per IP**. There are no per-session, per-store or global caps. A distributed client can drive provider spend.                                                                                                          | High (cost abuse)                          |
| W4  | No bot protection (CAPTCHA / Turnstile) on quote or submit                                                                                                                                                                                         | Medium                                     |
| W5  | No address normalization beyond NFC/NFKC (kanji vs Arabic numerals, 丁目/番地/号 forms). There is no "did you mean" confirmation step for the customer.                                                                                            | Medium (UX, failed deliveries)             |
| W6  | Coordinates are stored with customer contact data indefinitely. There is no retention or purge policy (APPI), and provider terms on storing geocodes are unreviewed.                                                                               | Medium (compliance)                        |
| W7  | No provider usage metrics, budget alerts or circuit breaker. Each request waits for the full timeout during an outage.                                                                                                                             | Medium (ops)                               |
| W8  | The staff delivery-area map loads tiles from `tile.openstreetmap.org` by default (`NEXT_PUBLIC_MAP_TILE_URL` override exists). That tile server's usage policy does not suit commercial production use.                                            | Low (staff-only settings page)             |

## Missing production integrations

1. **Address validation / geocoding provider adapter** implementing `Geocoder`. The provider must return:
   - a standardized address
   - coordinates
   - a precision or granularity level
   - flags for which components were inferred or unconfirmed
2. **Postal-code → prefecture/city autofill.** This can use the Japan Post postal-code dataset loaded into a server-side
   table, which avoids paid calls entirely. Check the dataset's current terms before use.
3. Optional: **address autocomplete** (Places Autocomplete with session tokens). For Japanese addresses, postal-code
   autofill plus explicit 番地 entry usually gives most of the benefit at no cost. Treat autocomplete as P2.
4. **Driving distance** (Routes API) is needed only if FORRES requires road distance. The current model is
   straight-line, and the customer-facing copy says so.

## Provider options (to be decided by FORRES)

| Option                            | Notes                                                                                                                                                                                             |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Google **Address Validation API** | Purpose-built: verdict, granularity, inferred/unconfirmed components. **Confirm current Japan coverage before committing.** If Japan is not supported or limited, fall back to the Geocoding API. |
| Google **Geocoding API**          | Mature Japanese coverage. Use `location_type` (`ROOFTOP` / `RANGE_INTERPOLATED` acceptable; `GEOMETRIC_CENTER` / `APPROXIMATE` rejected) and reject `partial_match` unless the customer confirms. |
| Yahoo! JAPAN YOLP, ZENRIN, GSI    | Domestic alternatives. Compare accuracy on the acceptance address set, pricing and terms (storage, display requirements).                                                                         |

The adapter design already isolates this choice. Whatever is chosen, map the provider's result to the existing
`GeocodePrecision` and keep the precision policy in our code.

## Address validation policy (proposed)

1. **Accept** only premise/rooftop or building-level results. Accept street/interpolated results only when the house
   number (番地/号) was matched.
2. **Reject** postal-code, city or prefecture-level results with 422 `address_not_precise` and ask for the full 番地.
   Remove `postal_code` from `ACCEPTED_PRECISION` (D-02).
3. **Confirm corrections.** If the provider changed or inferred components, show the standardized address and require
   the customer to confirm it before quoting.
4. **Building and room** (建物名・部屋番号) go in `line2` and the instructions. They are not used for geocoding but are
   required for apartments (optional checkbox: "this is a house").
5. **Store snapshot.** Save the standardized address, precision, provider name and validation timestamp with the order
   (already partly done: `geocode_precision`).
6. **Fail safe.** Provider down, timeout or quota exhausted → 503 `geocoding_unavailable`, with "Choose pickup or try
   again later". Pickup stays available. **This is already implemented.**

## Recommended production architecture

```text
Browser                         API (server-side key only)                         Provider
───────                         ───────────────────────────                        ────────
postal code ──► GET /public/postal/:code ──► local Japan Post table (no paid call)
   ◄── prefecture + city
番地 + building, press "Check address"
         ──► POST /public/stores/:t/delivery/validate  (rate-limited, bot-checked, session-capped)
                  precheck store open/entitled/delivery on
                  cache hit? (normalized-address hash, short TTL, terms permitting) ─ yes ─┐
                  provider.validate(address) ──────────────────────────────────────────► │
                  precision policy → distance → tier → fee                                │
                  INSERT delivery_quotes (id, location, address_hash, std_address, ◄──────┘
                         lat/lng, precision, distance_m, tier_id, fee_yen, tiers_version,
                         expires_at = now + 15 min)
   ◄── { quoteId, standardizedAddress, needsConfirmation, distanceM, feeYen, expiresAt }
confirm corrections; cart review ──► POST /public/stores/:t/quote { quoteId, items }   (no provider call)
submit ──► POST /public/stores/:t/orders { quoteId, items, contact, expectedTotalYen }
                  in ONE transaction: quote exists, same location, not expired, not used,
                  address hash matches, tiers unchanged (else recompute fee from stored distance),
                  store open, items/menu-time valid, minimum met, expectedTotal matches;
                  mark quote used.  Expired quote → 409 quote_expired → client re-validates.
```

Design notes:

- Store quotes in **PostgreSQL** (a small `delivery_quotes` table with RLS and an expiry sweep), not only Redis. That
  way a Redis outage does not break checkout. Rows hold coordinates, so they are purged after expiry plus a grace period.
- One provider call per completed address check. Repeated quotes, cart edits and submission reuse the `quoteId`.
- The fee is always recomputed from the stored distance and the **current** tiers at submission. A client-held value is
  never trusted.

## API cost controls

| Control                           | Today                                                       | Required before enabling a paid provider                                                                                                                          |
| --------------------------------- | ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Redis-backed rate limiting        | ✓ (`onlineQuotePerIp` 60/min, `onlineOrderPerIp` 10/10 min) | Add `addressValidatePerIp` (e.g. 10/10 min) and per-store daily cap                                                                                               |
| Checkout-session limits           | ✗                                                           | Signed checkout-session cookie; max ~5 validations per session                                                                                                    |
| IP abuse controls                 | per-IP limits only                                          | + WAF rate rules at the edge                                                                                                                                      |
| Bot protection                    | ✗                                                           | Cloudflare Turnstile (or reCAPTCHA) token verified server-side on validate + submit                                                                               |
| Server-side credentials           | n/a                                                         | Key in the secret manager; never `NEXT_PUBLIC_*`                                                                                                                  |
| Restricted API keys               | n/a                                                         | Server key: API restriction (only the validation/geocoding API) + IP restriction (egress IPs). Browser key (autocomplete only, if used): HTTP-referrer restricted |
| Provider quotas                   | n/a                                                         | Daily request quota set in the provider console just above the expected peak                                                                                      |
| Billing alerts                    | n/a                                                         | Budget alerts at 50 / 90 / 100% to FORRES + developer                                                                                                             |
| Timeouts                          | ✓ (3 s)                                                     | Keep; add circuit breaker (open after N failures/30 s → fast 503)                                                                                                 |
| Retry policy                      | none (correct for interactive calls)                        | At most 1 retry on 5xx with jitter; never on 4xx; never in a loop                                                                                                 |
| Short-lived validation references | ✗                                                           | `delivery_quotes`, 15 min                                                                                                                                         |
| Caching within provider terms     | ✗                                                           | Only as the terms allow (verify the current Service Specific Terms; some providers restrict storing coordinates or using results without their map)               |
| Usage monitoring                  | ✗                                                           | Counter metric per outcome (ok / not_found / imprecise / unavailable) + daily log summary                                                                         |
| Never on keystrokes               | ✓ (geocoding only on quote/submit)                          | Keep: validate only on an explicit "Check address" action                                                                                                         |

## Required configuration

Environment variables (new):

| Variable                                                 | Purpose                                                                    |
| -------------------------------------------------------- | -------------------------------------------------------------------------- |
| `GEOCODER_PROVIDER`                                      | add the real provider value (e.g. `google_av`, `google_geocoding`, `yolp`) |
| `GEOCODER_API_KEY`                                       | server-side key (secret manager)                                           |
| `GEOCODER_TIMEOUT_MS`                                    | existing                                                                   |
| `GEOCODER_MIN_PRECISION`                                 | `premise` (default) / `street`                                             |
| `DELIVERY_QUOTE_TTL_SECONDS`                             | default 900                                                                |
| `ADDRESS_VALIDATIONS_PER_SESSION`                        | default 5                                                                  |
| `ADDRESS_VALIDATIONS_PER_LOCATION_PER_DAY`               | default e.g. 500                                                           |
| `TURNSTILE_SECRET_KEY`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY` | if bot protection is adopted                                               |
| `NEXT_PUBLIC_MAP_TILE_URL`                               | production tile provider (existing variable)                               |

Google Cloud configuration, if Google is chosen:

- A dedicated project, **owned by the party FORRES designates**, with a billing account.
- Enable only the required APIs.
- Create a restricted server key.
- Set quotas.
- Set budget alerts.
- Record the key's rotation procedure in the runbook.

## Estimated request volumes and cost drivers

Assumptions are stated in the table. **These are illustrative, not quotes.**

| Driver                             | Pilot assumption         | Calls/month (approx.) |
| ---------------------------------- | ------------------------ | --------------------- |
| Completed delivery orders          | 20/day × 30              | 600                   |
| Address checks per completed order | ~1.3 (corrections)       | ~780                  |
| Abandoned checks                   | ~50% extra               | ~390                  |
| **Total validations**              |                          | **~1,200**            |
| Same flow **without** quote reuse  | quote refreshes + submit | 3–5× more             |

Cost is driven by:

- the number of validations (and the SKU tier, if autocomplete is used)
- **abuse traffic**, which is the main financial risk at pilot scale
- driving-distance calls, if road distance is required

Look up current SKU prices and any monthly free usage on the provider's pricing page at implementation time. Do not rely
on remembered figures.

## Test plan

**Automated (CI, fake provider adapter):**

1. Precision policy: premise accepted, postal-code/city rejected (`address_not_precise`).
2. Provider timeout, 5xx and quota error each give 503 `geocoding_unavailable`. Pickup still orders successfully in the
   same test.
3. Circuit breaker opens after N failures and stops calling the provider.
4. Quote lifecycle:
   - an expired `quoteId` gives 409 `quote_expired`
   - a quote from another store is rejected
   - a reused quote is rejected
   - a quote whose address hash mismatches is rejected
5. Tier change between quote and submit: the fee is recomputed from the stored distance, the total mismatch gives
   409 `total_changed`, and no order is created.
6. Fee tampering: extra fields (`feeYen`, `lat`, `distanceM`, `validated`) give 400.
7. Rate limits: the per-session cap, per-IP cap and per-store daily cap each give 429.
8. Bot token missing or invalid gives 403 (when enabled).
9. `static_demo` is refused when `APP_ENV=production`, and a missing `APP_ENV` in a production image fails startup (B-10).
10. The provider key never appears in any API response or log line (log capture test).

**Contract test (manual job, not CI):** recorded real responses for 10 addresses, replayed against the adapter mapping.

## Real-address acceptance tests

FORRES supplies real addresses around the pilot store. The set should include:

| Category                                                      | Expected                                   |
| ------------------------------------------------------------- | ------------------------------------------ |
| Urban 丁目-番-号 with building + room                         | Accepted, correct tier                     |
| Same address with full-width digits / kanji numerals          | Same coordinates as above                  |
| 番地 with 枝番 (e.g. 123-4)                                   | Accepted                                   |
| Address just inside the radius (≈ radius − 100 m)             | In area, correct fee                       |
| Address just outside the radius (≈ radius + 100 m)            | `outside_delivery_area`                    |
| Postal code + city only (no 番地)                             | `address_not_precise`                      |
| Non-existent 番地                                             | `address_not_found` or confirmation prompt |
| Recently built address (new development)                      | Document provider behaviour                |
| Large-area postal code (suburban/rural, if in range)          | Rejected unless premise-level              |
| Kyoto-style 通り名 (上ル/下ル), if the restaurant is in Kyoto | Document provider behaviour                |
| Provider disabled during the test                             | Delivery unavailable message; pickup works |

Pass criterion: 100% of in-range valid addresses accepted with the correct fee; 0 out-of-range or imprecise addresses
accepted.

## Launch blockers (delivery only)

D-01 provider adapter; D-02 precision policy; D-03 server-issued quotes; D-04 bot protection, caps, quotas and billing
alerts; D-05 real-address acceptance. W6 retention policy should be decided before launch (P1). **None of these block
the dine-in pilot or pickup.**
