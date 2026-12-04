/**
 * Authoritative online-order money: item lines at current server prices (takeout tax channel) plus the delivery fee
 * calculated from the server-verified distance. Clients never send prices, fees or totals; the customer's reviewed
 * total is only compared, never used.
 */
import type { Tx } from "../../../infrastructure/database/db.js";
import { AppError, Errors } from "../../../shared/errors/app-error.js";
import {
  type GeocodeResult,
  type Geocoder,
  GeocodingUnavailableError,
} from "../../integrations/index.js";
import { type PricedLine, computeBill } from "../../orders/index.js";
import { type LocationSettings, listTaxRates } from "../../restaurants/index.js";
import {
  type FeeTier,
  type LatLng,
  cleanText,
  deliveryRadiusM,
  normalizePostalCode,
  straightLineMeters,
  tierFor,
} from "../domain/delivery.js";

export interface OnlineTotals {
  itemsSubtotalYen: number;
  deliveryFeeYen: number;
  taxBreakdown: { rateBp: number; baseYen: number; taxYen: number }[];
  taxTotalYen: number;
  totalYen: number;
  pricesIncludeTax: boolean;
}

export function computeOnlineTotals(
  lines: readonly PricedLine[],
  fee: { feeYen: number; taxRateBp: number } | null,
  location: Pick<LocationSettings, "pricesIncludeTax" | "taxRounding">,
): OnlineTotals {
  const feeLines =
    fee && fee.feeYen > 0
      ? [{ unitPriceYen: fee.feeYen, quantity: 1, taxRateBp: fee.taxRateBp }]
      : [];
  const bill = computeBill([...lines, ...feeLines], {
    pricesIncludeTax: location.pricesIncludeTax,
    rounding: location.taxRounding,
  });
  return {
    itemsSubtotalYen: lines.reduce((s, l) => s + l.unitPriceYen * l.quantity, 0),
    deliveryFeeYen: fee?.feeYen ?? 0,
    taxBreakdown: bill.taxBreakdown,
    taxTotalYen: bill.taxTotalYen,
    totalYen: bill.totalYen,
    pricesIncludeTax: bill.pricesIncludeTax,
  };
}

/**
 * Delivery is a service, taxed at the standard rate (not the reduced food rate). Uses the location's `standard` tax
 * rate, else its highest rate. PENDING accountant approval.
 */
export async function deliveryFeeTaxRateBp(tx: Tx, locationId: string): Promise<number> {
  const rates = await listTaxRates(tx, locationId);
  const standard = rates.find((r) => r.code === "standard");
  if (standard) return standard.rateBp;
  if (rates.length === 0)
    throw Errors.unprocessable("tax_not_configured", "No tax rate is configured for this store");
  return Math.max(...rates.map((r) => r.rateBp));
}

// ---------------------------------------------------------------- delivery address verification

export interface AddressInput {
  location?: LatLng | null | undefined;
  postalCode?: string | null | undefined;
  prefecture?: string | null | undefined;
  city?: string | null | undefined;
  line1: string;
  line2?: string | null | undefined;
  instructions?: string | null | undefined;
}

export interface VerifiedAddress {
  postalCode: string | null;
  prefecture: string | null;
  city: string | null;
  line1: string;
  line2: string | null;
  instructions: string | null;
  location: LatLng;
  /** "pin" = the customer's own map pin; otherwise the geocoder's precision. */
  precision: GeocodeResult["precision"] | "pin";
}

const ACCEPTED_PRECISION = new Set<GeocodeResult["precision"]>([
  "rooftop",
  "street",
  "postal_code",
]);

/**
 * Resolves the delivery point. Run OUTSIDE the database transaction.
 *
 * - Map pin (`location` given): the customer's pin IS the delivery point and decides the area and fee, the way
 *   delivery apps work (the rider goes to the pin). Moving the pin cannot get delivery to somewhere else: the food goes
 *   to the pin. `line1` (address or landmark) is required for the rider; postal code / prefecture / city are optional
 *   and stored only when valid. No geocoder is needed.
 * - Structured address (no `location`): geocoded on the SERVER. Failure behaviour (fail closed): provider down/slow ->
 *   503 geocoding_unavailable; address unknown -> 422 address_not_found; only a city/prefecture match -> 422
 *   address_not_precise.
 */
export async function verifyAddress(
  geocoder: Geocoder,
  input: AddressInput,
): Promise<VerifiedAddress> {
  const line1 = cleanText(input.line1, 120);
  if (input.location) {
    const { latitude, longitude } = input.location;
    if (!line1) throw Errors.validation({ address: "address or landmark is required" });
    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      Math.abs(latitude) > 90 ||
      Math.abs(longitude) > 180
    )
      throw Errors.validation({ address: "invalid map location" });
    return {
      postalCode: input.postalCode ? normalizePostalCode(input.postalCode) : null,
      prefecture: cleanText(input.prefecture, 10),
      city: cleanText(input.city, 60),
      line1,
      line2: cleanText(input.line2, 120),
      instructions: cleanText(input.instructions, 200),
      location: { latitude, longitude },
      precision: "pin",
    };
  }
  const postalCode = normalizePostalCode(input.postalCode ?? "");
  const prefecture = cleanText(input.prefecture, 10);
  const city = cleanText(input.city, 60);
  if (!postalCode || !prefecture || !city || !line1)
    throw Errors.validation({ address: "postal code, prefecture, city and street are required" });
  if (!geocoder.enabled)
    throw Errors.conflict("delivery_unavailable", "Delivery is not available right now");
  let result: GeocodeResult | null;
  try {
    result = await geocoder.geocode({
      postalCode,
      prefecture,
      city,
      line1,
      line2: cleanText(input.line2, 120),
    });
  } catch (err) {
    if (err instanceof GeocodingUnavailableError)
      throw new AppError(
        503,
        "geocoding_unavailable",
        "The address could not be checked right now",
      );
    throw err;
  }
  if (!result) throw Errors.unprocessable("address_not_found", "The address could not be found");
  if (!ACCEPTED_PRECISION.has(result.precision))
    throw Errors.unprocessable("address_not_precise", "Please enter the full street address");
  return {
    postalCode,
    prefecture,
    city,
    line1,
    line2: cleanText(input.line2, 120),
    instructions: cleanText(input.instructions, 200),
    location: { latitude: result.latitude, longitude: result.longitude },
    precision: result.precision,
  };
}

/** Distance (straight line) and the applicable fee tier, or 422 outside_delivery_area. */
export function deliveryTierFor(
  store: LatLng | null,
  tiers: readonly FeeTier[],
  address: VerifiedAddress,
): { distanceM: number; tier: FeeTier } {
  if (!store || tiers.length === 0)
    throw Errors.conflict("delivery_unavailable", "Delivery is not available right now");
  const distanceM = straightLineMeters(store, address.location);
  const tier = tierFor(tiers, distanceM);
  if (!tier) {
    throw Errors.unprocessable(
      "outside_delivery_area",
      "This address is outside the delivery area",
      {
        radiusM: deliveryRadiusM(tiers),
      },
    );
  }
  return { distanceM, tier };
}
