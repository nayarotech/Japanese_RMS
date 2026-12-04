/**
 * Place search (autocomplete) and reverse geocoding for the map pickers: the store's location in Online settings and
 * the customer's delivery pin. Browser-side, no API key.
 *
 * Provider: Photon (https://photon.komoot.io), an OpenStreetMap geocoder that supports search-as-you-type worldwide.
 * The public instance is fair-use only: for production traffic point NEXT_PUBLIC_PLACES_URL at a self-hosted Photon
 * (same API) or replace this module with a paid provider. Results only move the map; the pin the user confirms is what
 * gets saved, so a wrong suggestion never changes anything by itself.
 */

export interface Place {
  /** One-line label for the suggestion list and the address field. */
  label: string;
  latitude: number;
  longitude: number;
}

const BASE = (process.env.NEXT_PUBLIC_PLACES_URL || "https://photon.komoot.io").replace(/\/$/, "");

interface PhotonFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: Record<string, string | undefined>;
}

function labelOf(p: Record<string, string | undefined>): string {
  const street = [p["street"], p["housenumber"]].filter(Boolean).join(" ");
  const parts = [
    p["name"],
    street,
    p["locality"] ?? p["district"],
    p["city"],
    p["county"],
    p["state"],
    p["country"],
  ].filter((x): x is string => !!x && x.trim().length > 0);
  // Drop repeats ("Urlabari, Urlabari, Morang").
  return parts.filter((x, i) => parts.indexOf(x) === i).join(", ");
}

function toPlaces(json: unknown): Place[] {
  const features = (json as { features?: PhotonFeature[] } | null)?.features ?? [];
  const out: Place[] = [];
  for (const f of features) {
    const c = f.geometry?.coordinates;
    if (!c || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
    const label = labelOf(f.properties ?? {});
    if (label) out.push({ label, latitude: c[1], longitude: c[0] });
  }
  return out.filter((p, i) => out.findIndex((q) => q.label === p.label) === i);
}

/** Photon translates names only into a few languages; anything else uses local names. */
function langParam(locale: string): string {
  return locale === "en" ? "&lang=en" : "";
}

/** Suggestions for what the user typed. `near` biases results towards that point (e.g. the store). */
export async function searchPlaces(
  query: string,
  opts: {
    locale: string;
    near?: { latitude: number; longitude: number } | null;
    signal?: AbortSignal;
  },
): Promise<Place[]> {
  const q = query.trim();
  if (q.length < 3) return [];
  const bias = opts.near
    ? `&lat=${String(opts.near.latitude)}&lon=${String(opts.near.longitude)}`
    : "";
  const res = await fetch(
    `${BASE}/api/?q=${encodeURIComponent(q)}&limit=6${langParam(opts.locale)}${bias}`,
    opts.signal ? { signal: opts.signal } : {},
  );
  if (!res.ok) throw new Error(`place search failed: ${String(res.status)}`);
  return toPlaces(await res.json());
}

/** The nearest address to a point (after "use my location" or dragging the pin), or null. */
export async function reversePlace(
  latitude: number,
  longitude: number,
  locale: string,
): Promise<Place | null> {
  try {
    const res = await fetch(
      `${BASE}/reverse?lat=${String(latitude)}&lon=${String(longitude)}${langParam(locale)}`,
    );
    if (!res.ok) return null;
    return toPlaces(await res.json())[0] ?? null;
  } catch {
    return null;
  }
}

export type LocateError = "insecure" | "denied" | "unavailable";

/**
 * The device's current position. Browsers allow this only on secure pages (HTTPS or localhost): opened over plain
 * HTTP by LAN IP (phones in local testing) it fails with "insecure".
 */
export function currentPosition(): Promise<{ latitude: number; longitude: number }> {
  return new Promise((resolve, reject) => {
    if (typeof window === "undefined" || !window.isSecureContext || !("geolocation" in navigator)) {
      reject(new Error("insecure" satisfies LocateError));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (p) => {
        resolve({ latitude: p.coords.latitude, longitude: p.coords.longitude });
      },
      (err) => {
        const code: LocateError = err.code === err.PERMISSION_DENIED ? "denied" : "unavailable";
        reject(new Error(code));
      },
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 60_000 },
    );
  });
}
