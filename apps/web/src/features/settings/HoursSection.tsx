"use client";
/**
 * 営業時間: weekly opening periods (several per day, overnight allowed) and special days (closures, special hours).
 * Opening hours are informational: they do not restrict dine-in, QR, menu schedules or online ordering hours.
 */
import type {
  OpeningPeriodDto,
  RestaurantSettingsResponse,
  SpecialDayDto,
  WeeklyOpeningPeriodDto,
} from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Badge, Banner, Button, ConfirmButton } from "../../components/ui";
import { staffApi } from "../../lib/api";
import type { FormSubmitEvent } from "../../lib/forms";
import { Field, INPUT, SaveBar, Section, useSave } from "./common";

type S = RestaurantSettingsResponse;
/** Monday first, as Japanese restaurants usually list their week. */
const DAYS = [1, 2, 3, 4, 5, 6, 0] as const;
const TIME = "h-11 w-[7.5rem] rounded-[10px] border border-line bg-white px-2 disabled:bg-chip";

const overnight = (p: OpeningPeriodDto) => p.endTime <= p.startTime;

function PeriodEditor({
  periods,
  onChange,
  disabled,
  labelPrefix,
}: {
  periods: OpeningPeriodDto[];
  onChange: (next: OpeningPeriodDto[]) => void;
  disabled: boolean;
  labelPrefix: string;
}) {
  const t = useTranslations("settings.hours");
  return (
    <div className="space-y-2">
      {periods.map((p, i) => (
        <div key={i} className="flex flex-wrap items-center gap-2">
          <input
            type="time"
            aria-label={t("start", { label: labelPrefix, n: i + 1 })}
            value={p.startTime}
            disabled={disabled}
            required
            onChange={(e) =>
              onChange(periods.map((x, j) => (j === i ? { ...x, startTime: e.target.value } : x)))
            }
            className={TIME}
          />
          <span aria-hidden>–</span>
          <input
            type="time"
            aria-label={t("end", { label: labelPrefix, n: i + 1 })}
            value={p.endTime}
            disabled={disabled}
            required
            onChange={(e) =>
              onChange(periods.map((x, j) => (j === i ? { ...x, endTime: e.target.value } : x)))
            }
            className={TIME}
          />
          {overnight(p) && p.startTime && p.endTime && <Badge tone="neutral">{t("nextDay")}</Badge>}
          {!disabled && (
            <Button
              className="h-9 px-3 text-[13px]"
              aria-label={t("removePeriod", { label: labelPrefix, n: i + 1 })}
              onClick={() => onChange(periods.filter((_, j) => j !== i))}
            >
              {t("remove")}
            </Button>
          )}
        </div>
      ))}
      {!disabled && periods.length < 6 && (
        <Button
          className="h-9 px-3 text-[13px]"
          aria-label={t("addPeriodFor", { label: labelPrefix })}
          onClick={() =>
            onChange([
              ...periods,
              periods.length
                ? { startTime: "17:00", endTime: "22:00" }
                : { startTime: "11:00", endTime: "14:00" },
            ])
          }
        >
          + {t("addPeriod")}
        </Button>
      )}
    </div>
  );
}

export function HoursSection({
  s,
  reload,
  onDirty,
}: {
  s: S;
  reload: () => Promise<void>;
  onDirty: (section: string, dirty: boolean) => void;
}) {
  const t = useTranslations("settings");
  const dirty = (d: boolean) => onDirty("hours", d);
  const { busy, save, banner } = useSave(reload, dirty);
  const editable = s.permissions.canManage;
  const [week, setWeek] = useState<WeeklyOpeningPeriodDto[]>(s.hours.weekly);
  // After a save or a conflict reload, start again from the server's current hours.
  const [loadedVersion, setLoadedVersion] = useState(s.hours.version);
  if (loadedVersion !== s.hours.version) {
    setLoadedVersion(s.hours.version);
    setWeek(s.hours.weekly);
  }
  const today = s.hours.status.today;

  function submit(e: FormSubmitEvent) {
    e.preventDefault();
    void save(() =>
      staffApi.send("PUT", "/settings/hours", { version: s.hours.version, weekly: week }),
    );
  }

  return (
    <Section id="hours" title={t("hours.title")} description={t("hours.description")}>
      {banner}
      <Banner tone="info">
        {s.hours.status.open ? t("hours.openNow") : t("hours.closedNow")}{" "}
        {today.closed
          ? t("hours.todayClosed")
          : t("hours.todayPeriods", {
              periods: today.periods.map((p) => `${p.startTime}–${p.endTime}`).join(" / "),
            })}
        {today.source === "special" && ` (${t("hours.special")})`}
      </Banner>
      <p className="text-[13px] text-muted">{t("hours.informational")}</p>
      <form key={s.hours.version} onSubmit={submit} className="space-y-3">
        <ul className="divide-y divide-line-soft rounded-[12px] border border-line">
          {DAYS.map((d) => {
            const periods = week.filter((p) => p.dayOfWeek === d);
            const label = t(`weekdays.${String(d)}`);
            return (
              <li
                key={d}
                className="flex flex-wrap items-start gap-3 px-3 py-3"
                data-testid={`day-${String(d)}`}
              >
                <span className="w-20 shrink-0 pt-2.5 text-[14px] font-semibold">{label}</span>
                <div className="min-w-0 flex-1">
                  {periods.length === 0 && (
                    <p className="pb-2 pt-2.5 text-[14px] text-muted">{t("hours.closedDay")}</p>
                  )}
                  <PeriodEditor
                    periods={periods}
                    disabled={!editable}
                    labelPrefix={label}
                    onChange={(next) => {
                      setWeek((w) => [
                        ...w.filter((p) => p.dayOfWeek !== d),
                        ...next.map((p) => ({ ...p, dayOfWeek: d })),
                      ]);
                      dirty(true);
                    }}
                  />
                </div>
              </li>
            );
          })}
        </ul>
        <p className="text-[12px] text-muted">{t("hours.overnightHint")}</p>
        {editable && <SaveBar busy={busy} />}
      </form>
      <SpecialDays s={s} reload={reload} editable={editable} />
    </Section>
  );
}

function SpecialDays({
  s,
  reload,
  editable,
}: {
  s: S;
  reload: () => Promise<void>;
  editable: boolean;
}) {
  const t = useTranslations("settings");
  const locale = useLocale();
  const { busy, save, banner } = useSave(reload, () => undefined);
  const [editing, setEditing] = useState<SpecialDayDto | "new" | null>(null);
  const upcoming = s.hours.specialDays.filter((d) => d.date >= s.hours.today);
  const fmt = (date: string) =>
    new Intl.DateTimeFormat(locale === "ja" ? "ja-JP" : "en-GB", {
      // dateStyle cannot be combined with weekday (RangeError): spell the parts out.
      year: "numeric",
      month: "short",
      day: "numeric",
      weekday: "short",
      timeZone: "UTC",
    }).format(new Date(`${date}T00:00:00Z`));
  return (
    <div className="space-y-3 border-t border-line pt-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-[16px] font-bold">{t("special.title")}</h3>
        {editable && editing === null && (
          <Button className="h-10 px-4" onClick={() => setEditing("new")}>
            + {t("special.add")}
          </Button>
        )}
      </div>
      <p className="text-[13px] text-muted">{t("special.description")}</p>
      {banner}
      {editing && (
        <SpecialDayForm
          day={editing === "new" ? null : editing}
          today={s.hours.today}
          busy={busy}
          onCancel={() => setEditing(null)}
          onSubmit={(body) =>
            void save(
              () =>
                editing === "new"
                  ? staffApi.send("POST", "/settings/special-days", body)
                  : staffApi.send("PUT", `/settings/special-days/${editing.id}`, {
                      version: editing.version,
                      closed: body.closed,
                      periods: body.periods,
                      note: body.note,
                    }),
              t("special.saved"),
            ).then((ok) => {
              if (ok) setEditing(null);
            })
          }
        />
      )}
      {upcoming.length === 0 ? (
        <p className="rounded-[12px] border border-dashed border-line p-4 text-center text-[14px] text-muted">
          {t("special.empty")}
        </p>
      ) : (
        <ul
          className="divide-y divide-line-soft rounded-[12px] border border-line"
          aria-label={t("special.title")}
        >
          {upcoming.map((d) => (
            <li
              key={d.id}
              className="flex flex-wrap items-center gap-3 px-4 py-3"
              data-testid="special-day"
            >
              <span className="w-40 shrink-0 font-semibold">{fmt(d.date)}</span>
              <span className="min-w-0 flex-1 text-[14px]">
                {d.closed ? (
                  <Badge tone="dark">{t("special.closed")}</Badge>
                ) : (
                  d.periods.map((p) => `${p.startTime}–${p.endTime}`).join(" / ")
                )}
                {d.note && <span className="ml-2 text-muted">{d.note}</span>}
              </span>
              {editable && (
                <span className="flex gap-2">
                  <Button className="h-9 px-3 text-[13px]" onClick={() => setEditing(d)}>
                    {t("special.edit")}
                  </Button>
                  <ConfirmButton
                    label={t("special.delete")}
                    message={t("special.deleteConfirm", { date: fmt(d.date) })}
                    confirmLabel={t("special.delete")}
                    cancelLabel={t("cancel")}
                    className="h-9 px-3 text-[13px]"
                    onConfirm={() =>
                      void save(
                        () =>
                          staffApi.send("DELETE", `/settings/special-days/${d.id}`, {
                            version: d.version,
                          }),
                        t("special.deleted"),
                      )
                    }
                  />
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SpecialDayForm({
  day,
  today,
  busy,
  onCancel,
  onSubmit,
}: {
  day: SpecialDayDto | null;
  today: string;
  busy: boolean;
  onCancel: () => void;
  onSubmit: (body: {
    date: string;
    closed: boolean;
    periods: OpeningPeriodDto[];
    note: string | null;
  }) => void;
}) {
  const t = useTranslations("settings");
  const [date, setDate] = useState(day?.date ?? today);
  const [closed, setClosed] = useState(day?.closed ?? true);
  const [periods, setPeriods] = useState<OpeningPeriodDto[]>(
    day?.periods.length ? day.periods : [{ startTime: "11:00", endTime: "15:00" }],
  );
  const [note, setNote] = useState(day?.note ?? "");
  return (
    <form
      aria-label={day ? t("special.editTitle") : t("special.add")}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({ date, closed, periods: closed ? [] : periods, note: note.trim() || null });
      }}
      className="space-y-3 rounded-[12px] border border-line bg-canvas p-4"
    >
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Field label={t("special.date")}>
          <input
            type="date"
            required
            min={today}
            disabled={day !== null}
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={INPUT}
          />
        </Field>
        <Field label={t("special.note")} optional>
          <input
            maxLength={200}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            className={INPUT}
          />
        </Field>
      </div>
      <fieldset className="flex flex-wrap gap-4 text-[14px]">
        <legend className="sr-only">{t("special.kind")}</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="kind" checked={closed} onChange={() => setClosed(true)} />
          {t("special.closedAllDay")}
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="kind" checked={!closed} onChange={() => setClosed(false)} />
          {t("special.specialHours")}
        </label>
      </fieldset>
      {!closed && (
        <PeriodEditor
          periods={periods}
          onChange={setPeriods}
          disabled={false}
          labelPrefix={t("special.specialHours")}
        />
      )}
      <div className="flex justify-end gap-2">
        <Button className="h-11 px-4" onClick={onCancel} disabled={busy}>
          {t("cancel")}
        </Button>
        <Button type="submit" variant="dark" className="h-11 px-6" disabled={busy}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}
