"use client";
/**
 * Menus & Schedules (menu.manage): named menus such as Lunch, Dinner, All-Day or custom ones, their weekly service
 * times (several windows a day, overnight windows), and which EXISTING menu items each menu offers (one item can be
 * on several menus). The server decides live availability; this screen also offers a clearly separate preview for a
 * chosen day and time that never changes what can be ordered. Saving sends the loaded version (no lost updates).
 */
import type {
  LocalizedName,
  MenuAvailabilityDto,
  MenuAvailabilityMode,
  MenuDto,
  MenuInputDto,
  MenuItemDto,
  MenuPreviewResponse,
  MenuScheduleWindowDto,
  MenuTypeLabel,
  MenusResponse,
  StaffMenuResponse,
  StaffOrderableMenuResponse,
} from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useState } from "react";
import { LangToggle } from "../../../../../components/LangToggle";
import { MenuItemImage } from "../../../../../components/MenuItemImage";
import { PageHeader } from "../../../../../components/PageHeader";
import {
  Badge,
  Banner,
  Button,
  CloseButton,
  ConfirmButton,
  Spinner,
} from "../../../../../components/ui";
import { menuName, whenLabel } from "../../../../../features/menus/availability";
import { useStaff } from "../../../../../features/staff/StaffProvider";
import { ApiError, errorKey, staffApi } from "../../../../../lib/api";
import { formatYen, pickName } from "../../../../../lib/format";

type T = ReturnType<typeof useTranslations>;
type Window = Omit<MenuScheduleWindowDto, "isOvernight">;
interface Draft extends MenuInputDto {
  id: string | null;
  version: number;
  itemPrices: Record<string, number | null>;
}

const TYPES: MenuTypeLabel[] = ["breakfast", "lunch", "dinner", "all_day", "custom"];
/** Monday first, as Japanese restaurant schedules are usually read. 0 = Sunday. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const WEEKDAYS = [1, 2, 3, 4, 5];

const toMinutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
const isOvernight = (w: Window) => toMinutes(w.endTime) <= toMinutes(w.startTime);

function toDraft(m: MenuDto): Draft {
  return {
    id: m.id,
    version: m.version,
    nameJa: m.name.ja,
    nameEn: m.name.en,
    descriptionJa: m.description.ja,
    descriptionEn: m.description.en,
    menuType: m.menuType,
    availabilityMode: m.availabilityMode,
    isActive: m.isActive,
    displayOrder: m.displayOrder,
    schedules: m.schedules.map(({ dayOfWeek, startTime, endTime, isActive }) => ({
      dayOfWeek,
      startTime,
      endTime,
      isActive,
    })),
    itemIds: [...m.itemIds],
    itemPrices: { ...m.itemPrices },
  };
}

function newDraft(order: number): Draft {
  return {
    id: null,
    version: 0,
    nameJa: "",
    nameEn: null,
    descriptionJa: null,
    descriptionEn: null,
    menuType: "custom",
    availabilityMode: "scheduled",
    isActive: true,
    displayOrder: order,
    schedules: [],
    itemIds: [],
    itemPrices: {},
  };
}

/** "11:00–15:00", overnight ends shown as the next day ("18:00–翌02:00" / "18:00–02:00 (next day)"). */
function windowText(t: T, w: Window): string {
  return `${w.startTime}–${isOvernight(w) ? t("menuSchedule.nextDay", { time: w.endTime }) : w.endTime}`;
}

/** Compact weekly summary: days with the same times are grouped ("Mon–Fri 11:00–15:00 · Sat, Sun …"). */
function scheduleSummary(t: T, m: Pick<MenuDto, "availabilityMode" | "schedules">): string {
  if (m.availabilityMode === "operating_hours") return t("menuSchedule.followsHours");
  const keyOf = (d: number) =>
    m.schedules
      .filter((w) => w.dayOfWeek === d && w.isActive)
      .sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime))
      .map((w) => windowText(t, w))
      .join(", ");
  const runs: { days: number[]; key: string }[] = [];
  for (const d of WEEK) {
    const key = keyOf(d);
    const last = runs.at(-1);
    if (last && last.key === key) last.days.push(d);
    else runs.push({ days: [d], key });
  }
  const parts = runs
    .filter((r) => r.key !== "")
    .map((r) => {
      const label = (d: number) => t(`weekdays.${String(d)}`);
      const days =
        r.days.length >= 3
          ? `${label(r.days[0] ?? 0)}–${label(r.days.at(-1) ?? 0)}`
          : r.days.map(label).join(", ");
      return `${days} ${r.key}`;
    });
  return parts.length > 0 ? parts.join(" · ") : t("menuSchedule.noTimes");
}

function adminErrorText(t: T, err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "invalid_menu_schedule") {
      const problem = typeof err.details?.["problem"] === "string" ? err.details["problem"] : "";
      return t.has(`menuSchedule.problems.${problem}`)
        ? t(`menuSchedule.problems.${problem}`)
        : t("menuSchedule.problems.generic");
    }
    if (
      ["menu_name_taken", "invalid_menu_items", "too_many_menus", "validation_failed"].includes(
        err.code,
      )
    )
      return t(`menuSchedule.errors.${err.code}`);
  }
  return t(errorKey(err));
}

/** Today's date and the current time in the branch's time zone (defaults for the preview). */
function branchNow(timeZone: string): { date: string; time: string } {
  const now = new Date();
  const date = new Intl.DateTimeFormat("en-CA", { timeZone }).format(now);
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(now);
  return { date, time };
}

export default function MenusAdminPage() {
  const t = useTranslations();
  const locale = useLocale();
  const { me } = useStaff();
  const [data, setData] = useState<MenusResponse | null>(null);
  const [catalog, setCatalog] = useState<StaffMenuResponse | null>(null);
  const [live, setLive] = useState<MenuAvailabilityDto | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [menus, items, now] = await Promise.all([
        staffApi.get<MenusResponse>("/menus"),
        staffApi.get<StaffMenuResponse>("/menu"),
        staffApi.get<StaffOrderableMenuResponse>("/menu/orderable"),
      ]);
      setData(menus);
      setCatalog(items);
      setLive(now.availability);
    } catch (err) {
      setError(adminErrorText(t, err));
    }
  }, [t]);
  useEffect(() => {
    void load();
  }, [load]);

  const items = useMemo(
    () =>
      new Map((catalog?.categories ?? []).flatMap((c) => c.items.map((i) => [i.id, i] as const))),
    [catalog],
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <PageHeader title={t("menuSchedule.title")}>
        <Button
          variant="dark"
          className="h-11 px-4"
          disabled={!data}
          onClick={() => {
            setSaved(null);
            setDraft(newDraft(data?.menus.length ?? 0));
          }}
        >
          + {t("menuSchedule.newMenu")}
        </Button>
        <LangToggle />
      </PageHeader>
      <section className="min-h-0 flex-1 overflow-y-auto bg-canvas p-4 sm:p-6">
        <div className="w-full space-y-5">
          {error && <Banner>{error}</Banner>}
          {saved && <Banner tone="ok">{saved}</Banner>}
          {!data || !catalog ? (
            <Spinner label={t("common.loading")} />
          ) : (
            <>
              {live && <LiveNow live={live} />}
              {data.unassignedItemIds.length > 0 && (
                <Banner tone="info">
                  {t("menuSchedule.unassigned", { count: data.unassignedItemIds.length })}{" "}
                  <span className="font-normal">
                    {data.unassignedItemIds
                      .map((id) => items.get(id))
                      .filter((i): i is MenuItemDto => !!i)
                      .map((i) => pickName(i.name, locale))
                      .join("、")}
                  </span>
                </Banner>
              )}
              <MenuList
                menus={data.menus}
                onEdit={(m) => {
                  setSaved(null);
                  setDraft(toDraft(m));
                }}
              />
              <PreviewCard timeZone={me.location.timeZone} menus={data.menus} />
            </>
          )}
        </div>
      </section>
      {draft && catalog && (
        <MenuEditor
          key={draft.id ?? "new"}
          initial={draft}
          catalog={catalog}
          onClose={() => setDraft(null)}
          onSaved={async (message) => {
            setDraft(null);
            setSaved(message);
            await load();
          }}
          onConflict={async () => {
            await load();
          }}
        />
      )}
    </div>
  );
}

function Card({
  title,
  action,
  children,
}: {
  title: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="space-y-4 rounded-[16px] border border-line bg-white p-5">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-[18px] font-bold">{title}</h2>
        <div className="ml-auto">{action}</div>
      </div>
      {children}
    </section>
  );
}

/** What is orderable at the register and the tables RIGHT NOW (server time). */
function LiveNow({ live }: { live: MenuAvailabilityDto }) {
  const t = useTranslations();
  const locale = useLocale();
  const on = live.menus.filter((m) => m.isAvailable);
  const next = live.menus.filter((m) => !m.isAvailable && m.nextAvailableAt);
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-[16px] border border-line bg-white px-5 py-4">
      <span className="mr-1 inline-flex items-center gap-2 text-[14px] font-bold">
        <span aria-hidden className="size-2 rounded-full bg-ok" />
        {t("menuSchedule.liveNow", {
          time: whenLabel(live.serviceTime, live.serviceTime, live.timeZone, locale),
        })}
      </span>
      {on.length === 0 ? (
        <span className="text-[14px] text-muted">{t("menuSchedule.liveNone")}</span>
      ) : (
        on.map((m) => (
          <span
            key={m.id}
            className="rounded-full bg-brand-tint px-3 py-1 text-[13px] font-semibold text-brand-dark"
          >
            {menuName(m.name, locale)}
            {m.availableUntil &&
              ` · ${t("menuTabs.until", { time: whenLabel(m.availableUntil, live.serviceTime, live.timeZone, locale) })}`}
          </span>
        ))
      )}
      {next.map((m) => (
        <span key={m.id} className="rounded-full bg-chip px-3 py-1 text-[13px] text-muted">
          {menuName(m.name, locale)} ·{" "}
          {t("menuTabs.from", {
            time: whenLabel(m.nextAvailableAt ?? "", live.serviceTime, live.timeZone, locale),
          })}
        </span>
      ))}
      <span className="ml-auto text-[12px] text-muted">{t("menuSchedule.liveHint")}</span>
    </div>
  );
}

function MenuList({ menus, onEdit }: { menus: MenuDto[]; onEdit: (m: MenuDto) => void }) {
  const t = useTranslations();
  const locale = useLocale();
  if (menus.length === 0)
    return (
      <Card title={t("menuSchedule.menus")}>
        <p className="text-[14px] text-muted">{t("menuSchedule.empty")}</p>
      </Card>
    );
  return (
    <Card title={t("menuSchedule.menus")}>
      <ul className="divide-y divide-line-soft overflow-hidden rounded-[12px] border border-line">
        {menus.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-3 px-4 py-3.5 sm:gap-4">
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-[15px] font-bold">
                {menuName(m.name, locale)}
                {locale !== "en" && m.name.en && (
                  <span className="text-[13px] font-medium text-muted">{m.name.en}</span>
                )}
                <Badge>{t(`menuSchedule.types.${m.menuType}`)}</Badge>
                {!m.isActive && <Badge tone="dark">{t("menuSchedule.inactive")}</Badge>}
              </p>
              <p className="mt-1 text-[13px] text-ink-2">{scheduleSummary(t, m)}</p>
              {Object.keys(m.itemPrices).length > 0 && (
                <p className="mt-0.5 text-[12px] font-semibold text-brand-dark">
                  {t("menuSchedule.specialPrices", { count: Object.keys(m.itemPrices).length })}
                </p>
              )}
            </div>
            <span className="w-24 text-right text-[13px] text-muted tabular-nums">
              {t("menuSchedule.itemCount", { count: m.itemIds.length })}
            </span>
            <Button
              className="h-9 px-3 text-[13px]"
              aria-label={t("menuSchedule.editNamed", { name: menuName(m.name, locale) })}
              onClick={() => onEdit(m)}
            >
              {t("adminMenu.edit")}
            </Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

/** Preview for a chosen day and time. Read-only: it never changes what customers or the POS can order. */
function PreviewCard({ timeZone, menus }: { timeZone: string; menus: MenuDto[] }) {
  const t = useTranslations();
  const locale = useLocale();
  const initial = branchNow(timeZone);
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time);
  const [result, setResult] = useState<MenuPreviewResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = useId();

  async function run() {
    setBusy(true);
    setError(null);
    try {
      setResult(
        await staffApi.get<MenuPreviewResponse>(
          `/menus/preview?date=${encodeURIComponent(date)}&time=${encodeURIComponent(time)}`,
        ),
      );
    } catch (err) {
      setResult(null);
      setError(adminErrorText(t, err));
    } finally {
      setBusy(false);
    }
  }

  const column = (title: string, v: MenuAvailabilityDto) => (
    <div className="rounded-[12px] border border-line p-4">
      <h3 className="text-[14px] font-bold">{title}</h3>
      <ul className="mt-2 space-y-1.5">
        {v.menus.map((m) => (
          <li key={m.id} className="flex items-center gap-2 text-[14px]">
            <span
              aria-hidden
              className={`size-2 rounded-full ${m.isAvailable ? "bg-ok" : "bg-line"}`}
            />
            <span className={m.isAvailable ? "font-semibold" : "text-muted"}>
              {menuName(m.name, locale)}
            </span>
            <span className="ml-auto text-[12px] text-muted">
              {m.isAvailable
                ? t("menuSchedule.itemCount", { count: m.itemIds.length })
                : t("menuSchedule.previewOff")}
            </span>
          </li>
        ))}
        {v.menus.length === 0 && <li className="text-[14px] text-muted">—</li>}
      </ul>
    </div>
  );

  return (
    <Card title={t("menuSchedule.preview")}>
      <p className="text-[13px] text-muted">{t("menuSchedule.previewHint")}</p>
      <div className="flex flex-wrap items-end gap-3">
        <label htmlFor={`${ids}-d`} className="text-[13px] font-medium">
          {t("menuSchedule.previewDate")}
          <input
            id={`${ids}-d`}
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="mt-1 block h-11 rounded-[10px] border border-line px-3"
          />
        </label>
        <label htmlFor={`${ids}-t`} className="text-[13px] font-medium">
          {t("menuSchedule.previewTime")}
          <input
            id={`${ids}-t`}
            type="time"
            value={time}
            onChange={(e) => setTime(e.target.value)}
            className="mt-1 block h-11 rounded-[10px] border border-line px-3"
          />
        </label>
        <Button
          variant="dark"
          className="h-11 px-4"
          disabled={busy || !date || !time || menus.length === 0}
          onClick={() => void run()}
        >
          {busy && <Spinner label="" />}
          {t("menuSchedule.previewRun")}
        </Button>
      </div>
      {error && <Banner>{error}</Banner>}
      {result && (
        <div className="rp-fade space-y-3">
          <Banner tone="info">
            {t("menuSchedule.previewResult", {
              when: new Intl.DateTimeFormat(locale === "ja" ? "ja-JP" : "en-GB", {
                dateStyle: "full",
                timeStyle: "short",
                timeZone: result.timeZone,
              }).format(new Date(result.at)),
            })}
          </Banner>
          <div className="grid gap-3 sm:grid-cols-2">
            {column(t("menuSchedule.previewDineIn"), result.dineIn)}
            {result.online && column(t("menuSchedule.previewOnline"), result.online)}
          </div>
        </div>
      )}
    </Card>
  );
}

// ---------------------------------------------------------------- editor

function MenuEditor({
  initial,
  catalog,
  onClose,
  onSaved,
  onConflict,
}: {
  initial: Draft;
  catalog: StaffMenuResponse;
  onClose: () => void;
  onSaved: (message: string) => Promise<void>;
  onConflict: () => Promise<void>;
}) {
  const t = useTranslations();
  const [draft, setDraft] = useState<Draft>(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = useId();
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const name = draft.nameJa.trim() || t("menuSchedule.newMenu");

  async function save() {
    setSaving(true);
    setError(null);
    const body: MenuInputDto = {
      nameJa: draft.nameJa,
      nameEn: draft.nameEn?.trim() ? draft.nameEn : null,
      descriptionJa: draft.descriptionJa?.trim() ? draft.descriptionJa : null,
      descriptionEn: draft.descriptionEn?.trim() ? draft.descriptionEn : null,
      menuType: draft.menuType,
      availabilityMode: draft.availabilityMode,
      isActive: draft.isActive,
      displayOrder: draft.displayOrder,
      schedules: draft.availabilityMode === "scheduled" ? draft.schedules : [],
      itemIds: draft.itemIds,
      // Only prices of items still on the menu; blank = normal price.
      itemPrices: Object.fromEntries(draft.itemIds.map((id) => [id, draft.itemPrices[id] ?? null])),
    };
    try {
      if (draft.id) {
        await staffApi.send("PUT", `/menus/${draft.id}`, { ...body, version: draft.version });
      } else {
        await staffApi.send("POST", "/menus", body);
      }
      await onSaved(t("menuSchedule.saved", { name: draft.nameJa.trim() }));
    } catch (err) {
      setError(adminErrorText(t, err));
      setSaving(false);
      if (err instanceof ApiError && err.code === "version_conflict") await onConflict();
    }
  }

  async function remove() {
    if (!draft.id) return;
    setSaving(true);
    setError(null);
    try {
      await staffApi.send("DELETE", `/menus/${draft.id}`, { version: draft.version });
      await onSaved(t("menuSchedule.deleted", { name: draft.nameJa.trim() }));
    } catch (err) {
      setError(adminErrorText(t, err));
      setSaving(false);
    }
  }

  const input = "mt-1 h-11 w-full rounded-[10px] border border-line px-3";
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-0 sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-label={name}
        className="flex max-h-[100dvh] w-full max-w-4xl flex-col overflow-hidden rounded-t-[16px] bg-white shadow-xl sm:max-h-[calc(100dvh-2rem)] sm:rounded-[16px]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 border-b border-line-2 px-5 py-4">
          <h2 className="min-w-0 flex-1 truncate text-[18px] font-bold">
            {draft.id ? t("menuSchedule.editMenu") : t("menuSchedule.newMenu")}
          </h2>
          <Switch
            checked={draft.isActive}
            onChange={(v) => set({ isActive: v })}
            label={draft.isActive ? t("menuSchedule.active") : t("menuSchedule.inactive")}
          />
          <CloseButton
            onClick={() => {
              if (!saving) onClose();
            }}
          />
        </div>
        <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-5 py-5">
          <fieldset className="grid gap-3 sm:grid-cols-2">
            <legend className="mb-2 text-[15px] font-bold">{t("menuSchedule.details")}</legend>
            <label className="block text-[14px] font-medium">
              {t("menuSchedule.nameJa")}
              <input
                required
                maxLength={60}
                value={draft.nameJa}
                placeholder={t("menuSchedule.namePlaceholder")}
                onChange={(e) => set({ nameJa: e.target.value })}
                className={input}
              />
            </label>
            <label className="block text-[14px] font-medium">
              {t("menuSchedule.nameEn")}
              <input
                maxLength={60}
                value={draft.nameEn ?? ""}
                onChange={(e) => set({ nameEn: e.target.value })}
                className={input}
              />
            </label>
            <label className="block text-[14px] font-medium">
              {t("menuSchedule.descriptionJa")}
              <textarea
                maxLength={300}
                rows={2}
                value={draft.descriptionJa ?? ""}
                onChange={(e) => set({ descriptionJa: e.target.value })}
                className="mt-1 w-full rounded-[10px] border border-line px-3 py-2"
              />
            </label>
            <label className="block text-[14px] font-medium">
              {t("menuSchedule.descriptionEn")}
              <textarea
                maxLength={300}
                rows={2}
                value={draft.descriptionEn ?? ""}
                onChange={(e) => set({ descriptionEn: e.target.value })}
                className="mt-1 w-full rounded-[10px] border border-line px-3 py-2"
              />
            </label>
            <label className="block text-[14px] font-medium">
              {t("menuSchedule.type")}
              <select
                value={draft.menuType}
                onChange={(e) => {
                  const menuType = e.target.value as MenuTypeLabel;
                  // Convenience for a NEW menu without times: an all-day menu usually follows the hours.
                  const suggested: MenuAvailabilityMode =
                    menuType === "all_day" ? "operating_hours" : "scheduled";
                  set(
                    !draft.id && draft.schedules.length === 0
                      ? { menuType, availabilityMode: suggested }
                      : { menuType },
                  );
                }}
                className={input}
              >
                {TYPES.map((ty) => (
                  <option key={ty} value={ty}>
                    {t(`menuSchedule.types.${ty}`)}
                  </option>
                ))}
              </select>
              <span className="mt-1 block text-[12px] font-normal text-muted">
                {t("menuSchedule.typeHint")}
              </span>
            </label>
            <label className="block text-[14px] font-medium">
              {t("menuSchedule.displayOrder")}
              <input
                type="number"
                min={0}
                max={10000}
                step={1}
                value={draft.displayOrder}
                onChange={(e) =>
                  set({
                    displayOrder: Math.max(0, Math.min(10_000, Math.trunc(Number(e.target.value)))),
                  })
                }
                className={input}
              />
              <span className="mt-1 block text-[12px] font-normal text-muted">
                {t("menuSchedule.displayOrderHint")}
              </span>
            </label>
          </fieldset>

          <fieldset>
            <legend className="mb-2 text-[15px] font-bold">
              {t("menuSchedule.whenAvailable")}
            </legend>
            <div role="radiogroup" className="grid gap-2 sm:grid-cols-2">
              {(["scheduled", "operating_hours"] as const).map((mode) => {
                const on = draft.availabilityMode === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    role="radio"
                    aria-checked={on}
                    onClick={() => set({ availabilityMode: mode })}
                    className={`rounded-[12px] border px-4 py-3 text-left ${on ? "border-ink ring-1 ring-ink" : "border-line hover:bg-panel"}`}
                  >
                    <span className="block text-[14px] font-bold">
                      {t(`menuSchedule.mode.${mode}`)}
                    </span>
                    <span className="mt-0.5 block text-[12px] text-muted">
                      {t(`menuSchedule.mode.${mode}Hint`)}
                    </span>
                  </button>
                );
              })}
            </div>
            {draft.availabilityMode === "scheduled" && (
              <ScheduleEditor
                windows={draft.schedules}
                onChange={(schedules) => set({ schedules })}
              />
            )}
          </fieldset>

          <ItemAssignment
            catalog={catalog}
            itemIds={draft.itemIds}
            prices={draft.itemPrices}
            onChange={(itemIds) => set({ itemIds })}
            onPriceChange={(id, price) => set({ itemPrices: { ...draft.itemPrices, [id]: price } })}
          />
        </div>
        <div className="space-y-3 border-t border-line-2 bg-panel px-5 py-4">
          {error && <Banner>{error}</Banner>}
          <div className="flex flex-wrap items-center gap-2">
            {draft.id && (
              <ConfirmButton
                className="h-12 px-4 text-brand-dark"
                variant="ghost"
                label={t("menuSchedule.delete")}
                message={t("menuSchedule.deleteConfirm", { name })}
                confirmLabel={t("menuSchedule.delete")}
                cancelLabel={t("common.cancel")}
                onConfirm={() => void remove()}
              />
            )}
            <span className="hidden text-[12px] text-muted sm:block" id={`${ids}-hint`}>
              {t("menuSchedule.timesHint")}
            </span>
            <div className="ml-auto grid grid-cols-2 gap-2">
              <Button className="h-12 px-5" onClick={onClose} disabled={saving}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="dark"
                className="h-12 px-5"
                disabled={saving || !draft.nameJa.trim()}
                aria-describedby={`${ids}-hint`}
                onClick={() => void save()}
              >
                {saving && <Spinner label="" />}
                {draft.id ? t("common.save") : t("adminMenu.create")}
              </Button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function Switch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`inline-flex h-9 items-center gap-2 rounded-full px-3 text-[13px] font-semibold ${checked ? "bg-brand-tint text-brand" : "bg-chip text-muted"}`}
    >
      <span
        aria-hidden
        className={`relative h-5 w-9 rounded-full transition-colors ${checked ? "bg-brand" : "bg-line"}`}
      >
        <span
          className={`absolute top-0.5 size-4 rounded-full bg-white shadow transition-[left] ${checked ? "left-[18px]" : "left-0.5"}`}
        />
      </span>
      {label}
    </button>
  );
}

/** Simple weekly editor: one row per day, any number of time windows per day, overnight windows marked. */
function ScheduleEditor({
  windows,
  onChange,
}: {
  windows: Window[];
  onChange: (w: Window[]) => void;
}) {
  const t = useTranslations();
  const ofDay = (d: number) => windows.filter((w) => w.dayOfWeek === d);
  const replaceDay = (d: number, list: Window[]) =>
    onChange([...windows.filter((w) => w.dayOfWeek !== d), ...list]);
  const copyTo = (from: number, days: number[]) =>
    onChange([
      ...windows.filter((w) => !days.includes(w.dayOfWeek) || w.dayOfWeek === from),
      ...days
        .filter((d) => d !== from)
        .flatMap((d) => ofDay(from).map((w) => ({ ...w, dayOfWeek: d }))),
    ]);

  return (
    <div className="mt-3 overflow-hidden rounded-[12px] border border-line">
      <ul className="divide-y divide-line-soft">
        {WEEK.map((d) => {
          const list = ofDay(d);
          return (
            <li key={d} className="flex flex-wrap items-start gap-3 px-4 py-3">
              <span className="w-10 pt-2.5 text-[14px] font-bold">
                {t(`weekdays.${String(d)}`)}
              </span>
              <div className="min-w-0 flex-1 space-y-2">
                {list.length === 0 && (
                  <p className="pt-2.5 text-[13px] text-muted">{t("menuSchedule.notServed")}</p>
                )}
                {list.map((w, i) => {
                  const update = (patch: Partial<Window>) =>
                    replaceDay(
                      d,
                      list.map((x, j) => (j === i ? { ...x, ...patch } : x)),
                    );
                  return (
                    <div
                      key={i}
                      className={`flex flex-wrap items-center gap-2 ${w.isActive ? "" : "opacity-50"}`}
                    >
                      <input
                        type="time"
                        step={60}
                        aria-label={t("menuSchedule.start")}
                        value={w.startTime}
                        onChange={(e) => update({ startTime: e.target.value })}
                        className="h-10 rounded-[10px] border border-line px-2 text-[14px]"
                      />
                      <span aria-hidden>–</span>
                      <input
                        type="time"
                        step={60}
                        aria-label={t("menuSchedule.end")}
                        value={w.endTime === "24:00" ? "00:00" : w.endTime}
                        onChange={(e) => update({ endTime: e.target.value })}
                        className="h-10 rounded-[10px] border border-line px-2 text-[14px]"
                      />
                      {w.startTime && w.endTime && isOvernight(w) && (
                        <span className="rounded-full bg-chip px-2 py-0.5 text-[12px] font-semibold text-ink-2">
                          {t("menuSchedule.overnight")}
                        </span>
                      )}
                      <label className="ml-1 inline-flex items-center gap-1.5 text-[12px] text-muted">
                        <input
                          type="checkbox"
                          checked={w.isActive}
                          onChange={(e) => update({ isActive: e.target.checked })}
                        />
                        {t("menuSchedule.windowOn")}
                      </label>
                      <button
                        type="button"
                        aria-label={t("menuSchedule.removeTime")}
                        onClick={() =>
                          replaceDay(
                            d,
                            list.filter((_, j) => j !== i),
                          )
                        }
                        className="ml-auto size-9 rounded-[10px] text-[18px] text-muted hover:bg-chip"
                      >
                        ×
                      </button>
                    </div>
                  );
                })}
                <div className="flex flex-wrap gap-x-4 gap-y-1">
                  <button
                    type="button"
                    onClick={() =>
                      replaceDay(d, [
                        ...list,
                        list.length === 0
                          ? { dayOfWeek: d, startTime: "11:00", endTime: "15:00", isActive: true }
                          : { dayOfWeek: d, startTime: "17:00", endTime: "22:00", isActive: true },
                      ])
                    }
                    className="text-[13px] font-semibold text-brand"
                  >
                    + {t("menuSchedule.addTime")}
                  </button>
                  {list.length > 0 && (
                    <>
                      <button
                        type="button"
                        onClick={() => copyTo(d, WEEKDAYS)}
                        className="text-[13px] font-semibold text-ink-2 hover:underline"
                      >
                        {t("menuSchedule.copyWeekdays")}
                      </button>
                      <button
                        type="button"
                        onClick={() => copyTo(d, WEEK)}
                        className="text-[13px] font-semibold text-ink-2 hover:underline"
                      >
                        {t("menuSchedule.copyAll")}
                      </button>
                    </>
                  )}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Pick existing menu items (search, add, remove, reorder). Items are shared, never copied. */
function ItemAssignment({
  catalog,
  itemIds,
  prices,
  onChange,
  onPriceChange,
}: {
  catalog: StaffMenuResponse;
  itemIds: string[];
  prices: Record<string, number | null>;
  onChange: (ids: string[]) => void;
  onPriceChange: (itemId: string, price: number | null) => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const byId = useMemo(
    () => new Map(catalog.categories.flatMap((c) => c.items.map((i) => [i.id, i] as const))),
    [catalog],
  );
  const selected = new Set(itemIds);
  const q = query.trim().toLowerCase();
  const matches = (i: MenuItemDto) =>
    !q ||
    i.name.ja.toLowerCase().includes(q) ||
    (i.name.en ?? "").toLowerCase().includes(q) ||
    (i.code ?? "").toLowerCase().includes(q);
  const move = (index: number, delta: number) => {
    const next = [...itemIds];
    const [x] = next.splice(index, 1);
    if (x === undefined) return;
    next.splice(Math.max(0, Math.min(next.length, index + delta)), 0, x);
    onChange(next);
  };
  const label = (n: LocalizedName) => pickName(n, locale);

  return (
    <fieldset>
      <legend className="mb-2 text-[15px] font-bold">
        {t("menuSchedule.items")}{" "}
        <span className="text-[13px] font-medium text-muted">
          {t("menuSchedule.itemCount", { count: itemIds.length })}
        </span>
      </legend>
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-[12px] border border-line">
          <div className="border-b border-line-soft px-4 py-2.5">
            <p className="flex items-center justify-between text-[13px] font-semibold text-ink-2">
              <span>{t("menuSchedule.onThisMenu")}</span>
              <span>{t("menuSchedule.priceOnMenu")}</span>
            </p>
            <p className="mt-0.5 text-[12px] text-muted">{t("menuSchedule.priceHint")}</p>
          </div>
          {itemIds.length === 0 ? (
            <p className="px-4 py-6 text-center text-[13px] text-muted">
              {t("menuSchedule.noItems")}
            </p>
          ) : (
            <ol className="max-h-[360px] divide-y divide-line-soft overflow-y-auto">
              {itemIds.map((id, index) => {
                const item = byId.get(id);
                const name = item ? label(item.name) : id;
                return (
                  <li key={id} className="flex items-center gap-2 px-3 py-2">
                    <span className="w-6 text-right text-[12px] text-muted tabular-nums">
                      {index + 1}
                    </span>
                    <MenuItemImage
                      image={item?.image ?? null}
                      name={name}
                      className="size-9 rounded-[8px]"
                      letterClassName="text-[14px]"
                    />
                    <span className="min-w-0 flex-1 truncate text-[14px]">
                      {name}
                      {item && !item.isActive && (
                        <span className="ml-1.5 text-[12px] text-muted">
                          ({t("menuSchedule.itemHidden")})
                        </span>
                      )}
                    </span>
                    <PriceInput
                      name={name}
                      normal={item?.priceYen ?? null}
                      value={prices[id] ?? null}
                      onChange={(p) => onPriceChange(id, p)}
                    />
                    <button
                      type="button"
                      disabled={index === 0}
                      aria-label={t("menuSchedule.moveUp", { name })}
                      onClick={() => move(index, -1)}
                      className="size-8 rounded-[8px] text-muted hover:bg-chip disabled:opacity-30"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      disabled={index === itemIds.length - 1}
                      aria-label={t("menuSchedule.moveDown", { name })}
                      onClick={() => move(index, 1)}
                      className="size-8 rounded-[8px] text-muted hover:bg-chip disabled:opacity-30"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={t("menuSchedule.removeItem", { name })}
                      onClick={() => onChange(itemIds.filter((x) => x !== id))}
                      className="size-8 rounded-[8px] text-[16px] text-muted hover:bg-chip"
                    >
                      ×
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
        <div className="rounded-[12px] border border-line">
          <div className="border-b border-line-soft p-3">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("menuSchedule.searchItems")}
              aria-label={t("menuSchedule.searchItems")}
              className="h-10 w-full rounded-[10px] border border-line bg-white px-3 text-[14px]"
            />
          </div>
          <div className="max-h-[360px] overflow-y-auto">
            {catalog.categories.map((c) => {
              const list = c.items.filter(matches);
              if (list.length === 0) return null;
              const missing = list.filter((i) => !selected.has(i.id));
              return (
                <div key={c.id}>
                  <div className="sticky top-0 flex items-center justify-between bg-panel px-4 py-1.5">
                    <span className="text-[12px] font-bold text-ink-2">{label(c.name)}</span>
                    {missing.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onChange([...itemIds, ...missing.map((i) => i.id)])}
                        className="text-[12px] font-semibold text-brand"
                      >
                        {t("menuSchedule.addAll")}
                      </button>
                    )}
                  </div>
                  <ul>
                    {list.map((i) => {
                      const on = selected.has(i.id);
                      return (
                        <li key={i.id} className="flex items-center gap-2 px-4 py-1.5">
                          <span className="min-w-0 flex-1 truncate text-[14px]">
                            {label(i.name)}
                          </span>
                          <button
                            type="button"
                            aria-pressed={on}
                            onClick={() =>
                              onChange(on ? itemIds.filter((x) => x !== i.id) : [...itemIds, i.id])
                            }
                            className={`h-8 rounded-full px-3 text-[12px] font-semibold ${on ? "bg-brand-tint text-brand" : "border border-line bg-white text-ink-2"}`}
                          >
                            {on ? `✓ ${t("menuSchedule.added")}` : `+ ${t("menuSchedule.add")}`}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </fieldset>
  );
}

/** Price of one item on this menu: blank = the item's normal price (shown as the placeholder). */
function PriceInput({
  name,
  normal,
  value,
  onChange,
}: {
  name: string;
  normal: number | null;
  value: number | null;
  onChange: (price: number | null) => void;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const differs = value !== null && normal !== null && value !== normal;
  return (
    <label className="relative shrink-0">
      <span className="sr-only">{t("menuSchedule.priceFor", { name })}</span>
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-[12px] text-muted"
      >
        ¥
      </span>
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={10_000_000}
        step={1}
        value={value ?? ""}
        placeholder={normal !== null ? String(normal) : ""}
        title={
          normal !== null
            ? t("menuSchedule.normalPrice", { price: formatYen(normal, locale) })
            : undefined
        }
        onChange={(e) => {
          const raw = e.target.value.trim();
          if (raw === "") {
            onChange(null);
            return;
          }
          const n = Math.trunc(Number(raw));
          onChange(Number.isFinite(n) ? Math.max(0, Math.min(10_000_000, n)) : null);
        }}
        className={`h-9 w-[92px] rounded-[8px] border pl-5 pr-2 text-right text-[13px] tabular-nums ${differs ? "border-brand bg-brand-tint font-semibold text-brand-dark" : "border-line"}`}
      />
    </label>
  );
}
