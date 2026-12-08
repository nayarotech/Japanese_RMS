"use client";
/**
 * Reusable option groups (ご飯の量, 麺のかたさ, トッピング ...): list, create, edit, delete, and one-tap sold out per
 * option. A group is edited as a whole with optimistic concurrency; the same group can be attached to many items from
 * the item form. Rules: required = at least one choice (min >= 1); single choice = max 1 (radio for customers).
 */
import type {
  MenuOptionGroupAdminDto,
  MenuOptionGroupInputDto,
} from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import { Banner, Button, Dialog } from "../../components/ui";
import { errorKey, staffApi } from "../../lib/api";
import { formatYen, pickName } from "../../lib/format";
import { randomId } from "../../lib/random-id";

interface OptionRow {
  key: string;
  id?: string | undefined;
  nameJa: string;
  nameEn: string;
  priceDeltaYen: string;
  isDefault: boolean;
  isAvailable: boolean;
}

const deltaLabel = (yen: number, locale: string) =>
  yen === 0 ? "±0" : `${yen > 0 ? "+" : "−"}${formatYen(Math.abs(yen), locale)}`;

export function OptionGroupsDialog({
  groups,
  onClose,
  onChanged,
}: {
  groups: MenuOptionGroupAdminDto[];
  onClose: () => void;
  onChanged: () => Promise<void>;
}) {
  const t = useTranslations("adminMenu.optionGroups");
  const tc = useTranslations();
  const locale = useLocale();
  const [editing, setEditing] = useState<MenuOptionGroupAdminDto | "new" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function toggleOption(optionId: string, isAvailable: boolean) {
    setError(null);
    try {
      await staffApi.send("PATCH", `/menu/options/${optionId}/availability`, { isAvailable });
    } catch (err) {
      setError(tc(errorKey(err)));
    }
    await onChanged();
  }

  if (editing)
    return (
      <GroupEditor
        group={editing === "new" ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={async () => {
          await onChanged();
          setEditing(null);
        }}
      />
    );

  return (
    <Dialog title={t("title")} onClose={onClose} wide>
      <p className="text-[13px] text-muted">{t("intro")}</p>
      {error && (
        <div className="mt-3">
          <Banner>{error}</Banner>
        </div>
      )}
      <ul className="mt-4 space-y-3">
        {groups.length === 0 && (
          <li className="rounded-[12px] border border-dashed border-line px-4 py-6 text-center text-[13px] text-muted">
            {t("empty")}
          </li>
        )}
        {groups.map((g) => (
          <li key={g.id} className="rounded-[12px] border border-line p-3">
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-[15px] font-bold">
                  {pickName(g.name, locale)}
                  {!g.isActive && (
                    <span className="ml-2 text-[12px] font-semibold text-muted">
                      ({t("inactive")})
                    </span>
                  )}
                </p>
                <p className="text-[12px] text-muted">
                  {ruleText(t, g.minSelect, g.maxSelect)} ·{" "}
                  {t("usedBy", { count: g.itemIds.length })}
                </p>
              </div>
              <Button className="h-9 px-3 text-[13px]" onClick={() => setEditing(g)}>
                {tc("adminMenu.edit")}
              </Button>
            </div>
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {g.options.map((o) => (
                <li key={o.id}>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={o.isAvailable}
                    title={o.isAvailable ? t("tapToSellOut") : t("tapToRestock")}
                    onClick={() => void toggleOption(o.id, !o.isAvailable)}
                    className={`rounded-full px-2.5 py-1 text-[12px] font-semibold ${o.isAvailable ? "bg-chip text-ink-2" : "bg-ink/10 text-muted line-through"}`}
                  >
                    {pickName(o.name, locale)} {deltaLabel(o.priceDeltaYen, locale)}
                    {!o.isAvailable && ` · ${tc("adminMenu.soldOut")}`}
                  </button>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      <div className="mt-5 grid grid-cols-2 gap-2">
        <Button className="h-12" onClick={onClose}>
          {tc("common.close")}
        </Button>
        <Button variant="dark" className="h-12" onClick={() => setEditing("new")}>
          + {t("add")}
        </Button>
      </div>
    </Dialog>
  );
}

function ruleText(
  t: ReturnType<typeof useTranslations<"adminMenu.optionGroups">>,
  min: number,
  max: number,
): string {
  const kind = max === 1 ? t("single") : t("multiple", { max });
  return `${min >= 1 ? t("required") : t("optional")} · ${kind}`;
}

function GroupEditor({
  group,
  onClose,
  onSaved,
}: {
  group: MenuOptionGroupAdminDto | null;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useTranslations("adminMenu.optionGroups");
  const tc = useTranslations();
  const [nameJa, setNameJa] = useState(group?.name.ja ?? "");
  const [nameEn, setNameEn] = useState(group?.name.en ?? "");
  const [required, setRequired] = useState((group?.minSelect ?? 1) >= 1);
  const [multiple, setMultiple] = useState((group?.maxSelect ?? 1) > 1);
  const [minSelect, setMinSelect] = useState(Math.max(1, group?.minSelect ?? 1));
  const [maxSelect, setMaxSelect] = useState(Math.max(2, group?.maxSelect ?? 2));
  const [isActive, setIsActive] = useState(group?.isActive ?? true);
  const [rows, setRows] = useState<OptionRow[]>(() =>
    group
      ? group.options.map((o) => ({
          key: o.id,
          id: o.id,
          nameJa: o.name.ja,
          nameEn: o.name.en ?? "",
          priceDeltaYen: String(o.priceDeltaYen),
          isDefault: o.isDefault,
          isAvailable: o.isAvailable,
        }))
      : [newRow(), newRow()],
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const min = required ? (multiple ? minSelect : 1) : 0;
  const max = multiple ? maxSelect : 1;
  const filled = rows.filter((r) => r.nameJa.trim());
  // Client checks mirror the server's (which remain authoritative).
  const problem =
    filled.length === 0
      ? t("errNoOptions")
      : max < min
        ? t("errMaxMin")
        : min > filled.length
          ? t("errMinOptions")
          : filled.some((r) => !/^-?\d{1,7}$/.test(r.priceDeltaYen.trim()))
            ? t("errDelta")
            : filled.filter((r) => r.isDefault).length > max
              ? t("errDefaults")
              : new Set(filled.map((r) => r.nameJa.trim().toLowerCase())).size !== filled.length
                ? t("errDuplicate")
                : null;

  const update = (key: string, patch: Partial<OptionRow>) =>
    setRows((cur) => cur.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const move = (index: number, by: number) =>
    setRows((cur) => {
      const next = [...cur];
      const [row] = next.splice(index, 1);
      if (row) next.splice(index + by, 0, row);
      return next;
    });

  async function save() {
    if (problem || !nameJa.trim()) return;
    const body: MenuOptionGroupInputDto & { version?: number } = {
      nameJa: nameJa.trim(),
      nameEn: nameEn.trim() || null,
      minSelect: min,
      maxSelect: max,
      isActive,
      options: filled.map((r) => ({
        ...(r.id ? { id: r.id } : {}),
        nameJa: r.nameJa.trim(),
        nameEn: r.nameEn.trim() || null,
        priceDeltaYen: Number(r.priceDeltaYen.trim()),
        isDefault: r.isDefault,
        isAvailable: r.isAvailable,
      })),
    };
    setSaving(true);
    setError(null);
    try {
      if (group)
        await staffApi.send("PUT", `/menu/option-groups/${group.id}`, {
          ...body,
          version: group.version,
        });
      else await staffApi.send("POST", "/menu/option-groups", body);
      await onSaved();
    } catch (err) {
      setError(tc(errorKey(err)));
      setSaving(false);
    }
  }

  async function remove() {
    if (!group) return;
    setSaving(true);
    setError(null);
    try {
      await staffApi.send("DELETE", `/menu/option-groups/${group.id}`, { version: group.version });
      await onSaved();
    } catch (err) {
      setError(tc(errorKey(err)));
      setSaving(false);
    }
  }

  const input = "h-10 w-full rounded-[8px] border border-line px-2.5 text-[14px]";
  return (
    <Dialog
      title={group ? t("edit") : t("add")}
      onClose={() => {
        if (!saving) onClose();
      }}
      wide
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[13px] font-medium">
            {t("nameJa")}
            <input
              value={nameJa}
              maxLength={60}
              required
              autoFocus
              placeholder="ご飯の量"
              onChange={(e) => setNameJa(e.target.value)}
              className={`mt-1 ${input}`}
            />
          </label>
          <label className="text-[13px] font-medium">
            {t("nameEn")}
            <input
              value={nameEn}
              maxLength={60}
              placeholder="Rice size"
              onChange={(e) => setNameEn(e.target.value)}
              className={`mt-1 ${input}`}
            />
          </label>
        </div>

        <div className="flex flex-wrap gap-x-5 gap-y-2 rounded-[10px] bg-panel p-3 text-[14px]">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={required}
              onChange={(e) => setRequired(e.target.checked)}
            />
            {t("requiredLabel")}
          </label>
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={multiple}
              onChange={(e) => setMultiple(e.target.checked)}
            />
            {t("multipleLabel")}
          </label>
          {multiple && (
            <span className="flex items-center gap-2">
              {required && (
                <label className="flex items-center gap-1">
                  {t("min")}
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={minSelect}
                    onChange={(e) => setMinSelect(Number(e.target.value) || 1)}
                    className="h-9 w-16 rounded-[8px] border border-line px-2"
                  />
                </label>
              )}
              <label className="flex items-center gap-1">
                {t("max")}
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={maxSelect}
                  onChange={(e) => setMaxSelect(Number(e.target.value) || 1)}
                  className="h-9 w-16 rounded-[8px] border border-line px-2"
                />
              </label>
            </span>
          )}
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={isActive}
              onChange={(e) => setIsActive(e.target.checked)}
            />
            {t("activeLabel")}
          </label>
        </div>

        <div>
          <div className="grid grid-cols-[1fr_1fr_88px_auto] gap-1.5 px-1 text-[11px] font-semibold text-muted">
            <span>{t("optionNameJa")}</span>
            <span>{t("optionNameEn")}</span>
            <span>{t("delta")}</span>
            <span />
          </div>
          <ul className="mt-1 space-y-1.5">
            {rows.map((r, index) => (
              <li key={r.key} className="rounded-[10px] border border-line-soft p-1.5">
                <div className="grid grid-cols-[1fr_1fr_88px_auto] items-center gap-1.5">
                  <input
                    value={r.nameJa}
                    maxLength={60}
                    aria-label={t("optionNameJa")}
                    placeholder="大盛り"
                    onChange={(e) => update(r.key, { nameJa: e.target.value })}
                    className={input}
                  />
                  <input
                    value={r.nameEn}
                    maxLength={60}
                    aria-label={t("optionNameEn")}
                    placeholder="Large"
                    onChange={(e) => update(r.key, { nameEn: e.target.value })}
                    className={input}
                  />
                  <input
                    value={r.priceDeltaYen}
                    inputMode="numeric"
                    aria-label={t("delta")}
                    onChange={(e) => update(r.key, { priceDeltaYen: e.target.value })}
                    className={`${input} text-right tabular-nums`}
                  />
                  <span className="flex">
                    <button
                      type="button"
                      aria-label={t("moveUp")}
                      disabled={index === 0}
                      onClick={() => move(index, -1)}
                      className="size-8 rounded text-muted disabled:opacity-30"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={t("moveDown")}
                      disabled={index === rows.length - 1}
                      onClick={() => move(index, 1)}
                      className="size-8 rounded text-muted disabled:opacity-30"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={t("removeOption")}
                      onClick={() => setRows((cur) => cur.filter((x) => x.key !== r.key))}
                      className="size-8 rounded text-brand-dark"
                    >
                      ×
                    </button>
                  </span>
                </div>
                <div className="mt-1 flex gap-4 px-1 text-[12px] text-ink-2">
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={r.isDefault}
                      onChange={(e) => update(r.key, { isDefault: e.target.checked })}
                    />
                    {t("default")}
                  </label>
                  <label className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={!r.isAvailable}
                      onChange={(e) => update(r.key, { isAvailable: !e.target.checked })}
                    />
                    {tc("adminMenu.soldOut")}
                  </label>
                </div>
              </li>
            ))}
          </ul>
          <button
            type="button"
            disabled={rows.length >= 30}
            onClick={() => setRows((cur) => [...cur, newRow()])}
            className="mt-2 text-[13px] font-semibold text-brand disabled:opacity-40"
          >
            + {t("addOption")}
          </button>
          <p className="mt-1 text-[12px] text-muted">{t("deltaHint")}</p>
        </div>

        {problem && <p className="text-[13px] font-semibold text-brand-dark">{problem}</p>}
        {error && <Banner>{error}</Banner>}
        <div className="flex gap-2 pt-1">
          {group && (
            <Button
              className="h-12 px-4 text-brand-dark"
              disabled={saving}
              onClick={() => void remove()}
            >
              {t("delete", { count: group.itemIds.length })}
            </Button>
          )}
          <Button className="h-12 flex-1" onClick={onClose} disabled={saving}>
            {tc("common.cancel")}
          </Button>
          <Button
            variant="dark"
            className="h-12 flex-1"
            disabled={saving || !!problem || !nameJa.trim()}
            onClick={() => void save()}
          >
            {tc("common.save")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

function newRow(): OptionRow {
  return {
    key: randomId(),
    nameJa: "",
    nameEn: "",
    priceDeltaYen: "0",
    isDefault: false,
    isAvailable: true,
  };
}
