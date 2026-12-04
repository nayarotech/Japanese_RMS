"use client";
/**
 * Address search with autocomplete plus "Use my current location", shared by the store-location map (Online settings)
 * and the customer's delivery pin. Picking a result or locating only reports a point: the caller moves its map pin,
 * which the user can still drag before saving / checking the address.
 */
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { type LocateError, type Place, currentPosition, searchPlaces } from "../lib/places";

export interface PickedPoint {
  latitude: number;
  longitude: number;
  /** Address text when it came from a search result (not from the device location). */
  label?: string;
}

export function LocationTools({
  onPick,
  near,
  tone = "staff",
}: {
  onPick: (p: PickedPoint) => void;
  /** Bias suggestions towards this point (the current pin or the store). */
  near?: { latitude: number; longitude: number } | null;
  tone?: "staff" | "customer";
}) {
  const t = useTranslations("places");
  const locale = useLocale();
  const id = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Place[]>([]);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [state, setState] = useState<"idle" | "searching" | "failed">("idle");
  const [locating, setLocating] = useState(false);
  const [locateError, setLocateError] = useState<LocateError | null>(null);
  const nearRef = useRef(near);
  nearRef.current = near;
  const skipNext = useRef(false);

  // Search as the user types (debounced; stale requests are aborted).
  useEffect(() => {
    if (skipNext.current) {
      skipNext.current = false;
      return;
    }
    const q = query.trim();
    if (q.length < 3) {
      setResults([]);
      setState("idle");
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setState("searching");
      searchPlaces(q, { locale, near: nearRef.current ?? null, signal: ctrl.signal })
        .then((r) => {
          setResults(r);
          setActive(r.length > 0 ? 0 : -1);
          setOpen(true);
          setState("idle");
        })
        .catch((err: unknown) => {
          if ((err as Error).name !== "AbortError") setState("failed");
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query, locale]);

  function choose(p: Place) {
    skipNext.current = true; // showing the chosen label must not search again
    setQuery(p.label);
    setOpen(false);
    setResults([]);
    onPick({ latitude: p.latitude, longitude: p.longitude, label: p.label });
  }

  async function locate() {
    setLocateError(null);
    setLocating(true);
    try {
      onPick(await currentPosition());
    } catch (err) {
      const code = (err as Error).message;
      setLocateError(code === "insecure" || code === "denied" ? code : "unavailable");
    } finally {
      setLocating(false);
    }
  }

  const listId = `${id}-list`;
  const input =
    tone === "customer"
      ? "h-12 rounded-[14px] border border-line bg-white px-4 text-[15px]"
      : "h-11 rounded-[10px] border border-line bg-white px-3 text-[14px]";
  const button =
    tone === "customer"
      ? "h-12 rounded-[14px] px-4 text-[14px]"
      : "h-11 rounded-[10px] px-3 text-[13px]";

  return (
    <div className="space-y-2">
      <div className="flex flex-col gap-2 sm:flex-row">
        <div className="relative min-w-0 flex-1">
          <input
            type="search"
            role="combobox"
            aria-expanded={open && results.length > 0}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && active >= 0 ? `${id}-opt-${String(active)}` : undefined}
            aria-label={t("search")}
            placeholder={t("search")}
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onFocus={() => results.length > 0 && setOpen(true)}
            onBlur={() => setTimeout(() => setOpen(false), 150)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setOpen(true);
                setActive((a) => Math.min(a + 1, results.length - 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              } else if (e.key === "Enter") {
                const pick = results[active];
                if (open && pick) {
                  e.preventDefault();
                  choose(pick);
                }
              } else if (e.key === "Escape") {
                setOpen(false);
              }
            }}
            className={`w-full ${input}`}
          />
          {open && results.length > 0 && (
            <ul
              id={listId}
              role="listbox"
              className="absolute inset-x-0 top-full z-[1100] mt-1 max-h-72 overflow-y-auto rounded-[12px] border border-line bg-white py-1 shadow-xl"
            >
              {results.map((p, i) => (
                <li
                  key={`${p.label}-${String(i)}`}
                  id={`${id}-opt-${String(i)}`}
                  role="option"
                  aria-selected={i === active}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    choose(p);
                  }}
                  onMouseEnter={() => setActive(i)}
                  className={`cursor-pointer px-3 py-2 text-[14px] ${i === active ? "bg-chip" : ""}`}
                >
                  {p.label}
                </li>
              ))}
            </ul>
          )}
        </div>
        <button
          type="button"
          onClick={() => void locate()}
          disabled={locating}
          className={`inline-flex shrink-0 items-center justify-center gap-2 border border-line bg-white font-semibold text-ink-2 hover:bg-chip disabled:opacity-60 ${button}`}
        >
          <svg
            aria-hidden
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
            <circle cx="12" cy="12" r="7" />
          </svg>
          {locating ? t("locating") : t("useMyLocation")}
        </button>
      </div>
      <p aria-live="polite" className="text-[12px] text-muted">
        {state === "searching"
          ? t("searching")
          : state === "failed"
            ? t("searchFailed")
            : open && results.length === 0 && query.trim().length >= 3
              ? t("noResults")
              : locateError
                ? t(`locate.${locateError}`)
                : t("hint")}
      </p>
    </div>
  );
}
