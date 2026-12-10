"use client";
/**
 * Menu management: categories (rename, show/hide, reorder, delete when empty), items (add/edit with description,
 * tags, allergens and option groups; reorder within a category; one-tap sold out), item photos and reusable option
 * groups. Prices are integer yen, tax-inclusive. Every save emits a realtime hint so customer phones refresh.
 * Also: time-limited plans (食べ放題 / 飲み放題) and the live customer preview (phone frame, refreshed after every save).
 */
import {
  ALLERGENS,
  MANDATORY_ALLERGEN_COUNT,
  MENU_ITEM_TAGS,
  type Allergen,
  type MenuCategoryDto,
  type MenuDto,
  type MenuItemDto,
  type MenuItemTag,
  type MenuOptionGroupAdminDto,
  type MenuPlanDto,
  type MenuPlansResponse,
  type MenusResponse,
  type StaffMenuResponse,
} from "@restaurant-platform/contracts";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { LangToggle } from "../../../../../components/LangToggle";
import { MenuItemImage } from "../../../../../components/MenuItemImage";
import { PageHeader } from "../../../../../components/PageHeader";
import { Banner, Button, ConfirmButton, Dialog, Spinner } from "../../../../../components/ui";
import {
  MenuPhotoField,
  type PhotoChange,
  photoErrorKey,
} from "../../../../../features/menu/MenuPhotoField";
import { menuName } from "../../../../../features/menus/availability";
import { OptionGroupsDialog } from "../../../../../features/menu/OptionGroupsManager";
import {
  CustomerPreview,
  type CustomerPreviewHandle,
} from "../../../../../features/menu/CustomerPreview";
import { PlansDialog } from "../../../../../features/menu/PlansManager";
import { errorKey, staffApi } from "../../../../../lib/api";
import { formatYen, pickName, ratePercent } from "../../../../../lib/format";
import { type FormSubmitEvent, field } from "../../../../../lib/forms";

/**
 * Editor state: a new item, or an existing one (by id, so it always reflects the latest loaded menu).
 * `session` keeps the dialog mounted when a just-created item switches to edit mode (e.g. to retry its photo).
 */
type Editor = { session: number } & ({ mode: "add" } | { mode: "edit"; itemId: string });
let editorSessions = 0;

interface ItemFields {
  categoryId: string;
  taxRateId: string;
  takeoutTaxRateId: string | null;
  takeoutAvailable: boolean;
  priceYen: number;
  nameJa: string;
  nameEn: string | null;
}

/** Select value meaning "enter the percentage by hand" (tax law changes faster than releases). */
const CUSTOM_TAX = "__custom";
/** Takeout select value meaning "dine-in only" (not sold for takeout / delivery). */
const NO_TAKEOUT = "__no_takeout";

/** Store rates highest first (10% standard, then 8% reduced): the usual choice on top. */
const byRateDesc = (rates: StaffMenuResponse["taxRates"]) =>
  [...rates].sort((a, b) => b.rateBp - a.rateBp);

/** Percent text ("8", "10", "8.5") to basis points; null when not a valid 0–100% with at most 2 decimals. */
function percentToBp(text: string): number | null {
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(text.trim())) return null;
  const bp = Math.round(Number(text) * 100);
  return bp >= 0 && bp <= 10_000 ? bp : null;
}

/** Replaces a "custom" tax choice with the id of the matching rate, creating that rate if needed. */
async function resolveTaxRate(f: FormData, name: string): Promise<void> {
  if (f.get(name) !== CUSTOM_TAX) return;
  const bp = percentToBp(field(f, `${name}Custom`));
  if (bp === null) throw new Error("invalid tax percent");
  const rate = await staffApi.send<{ id: string }>("POST", "/menu/tax-rates", { rateBp: bp });
  f.set(name, rate.id);
}

function readFields(f: FormData): ItemFields {
  return {
    categoryId: field(f, "categoryId"),
    taxRateId: field(f, "taxRateId"),
    takeoutTaxRateId:
      field(f, "takeoutTaxRateId") === NO_TAKEOUT ? null : field(f, "takeoutTaxRateId") || null,
    takeoutAvailable: field(f, "takeoutTaxRateId") !== NO_TAKEOUT,
    priceYen: Number(field(f, "priceYen")),
    nameJa: field(f, "nameJa"),
    nameEn: field(f, "nameEn") || null,
  };
}

export default function AdminMenuPage() {
  const t = useTranslations();
  const locale = useLocale();
  const [menu, setMenu] = useState<StaffMenuResponse | null>(null);
  // Named menus (Lunch, Dinner, All-Day…) each item is on: shown per item; managed on "Menus & Schedules".
  const [menus, setMenus] = useState<MenuDto[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [addingCategory, setAddingCategory] = useState(false);
  const [editingCategory, setEditingCategory] = useState<MenuCategoryDto | null>(null);
  const [optionGroups, setOptionGroups] = useState<MenuOptionGroupAdminDto[]>([]);
  const [showGroups, setShowGroups] = useState(false);
  const [plans, setPlans] = useState<MenuPlanDto[]>([]);
  const [showPlans, setShowPlans] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const preview = useRef<CustomerPreviewHandle>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    () =>
      staffApi
        .get<StaffMenuResponse>("/menu")
        .then((m) => {
          setMenu(m);
          // Every save ends with a reload: the phone preview follows.
          preview.current?.refresh();
          return m;
        })
        .catch((err: unknown) => {
          setError(t(errorKey(err)));
          return null;
        }),
    [t],
  );
  const loadMenus = useCallback(
    () =>
      staffApi
        .get<MenusResponse>("/menus")
        .then((r) => setMenus(r.menus))
        .catch(() => setMenus([])),
    [],
  );
  const loadGroups = useCallback(
    () =>
      staffApi
        .get<{ groups: MenuOptionGroupAdminDto[] }>("/menu/option-groups")
        .then((r) => setOptionGroups(r.groups))
        .catch(() => setOptionGroups([])),
    [],
  );
  const loadPlans = useCallback(
    () =>
      staffApi
        .get<MenuPlansResponse>("/menu/plans")
        .then((r) => setPlans(r.plans))
        .catch(() => setPlans([])),
    [],
  );
  useEffect(() => {
    void load();
    void loadMenus();
    void loadGroups();
    void loadPlans();
  }, [load, loadMenus, loadGroups, loadPlans]);
  /** Moves an entry one step and saves the full new order (categories, or items of one category). */
  const reorder = (ids: string[], index: number, by: number, path: string, key: string) => {
    const next = [...ids];
    const [id] = next.splice(index, 1);
    if (!id) return;
    next.splice(index + by, 0, id);
    void run(() => staffApi.send("PUT", path, { [key]: next }));
  };
  const menusOf = (itemId: string) => menus.filter((m) => m.itemIds.includes(itemId));

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(t(errorKey(err)));
    }
    await load();
  }

  const items = menu?.categories.flatMap((c) => c.items) ?? [];
  const editing =
    editor?.mode === "edit" ? (items.find((i) => i.id === editor.itemId) ?? null) : null;
  // Every item belongs to a category, so a new restaurant must create one before its first item.
  const hasCategories = (menu?.categories.length ?? 0) > 0;

  return (
    <>
      <PageHeader title={t("adminMenu.title")}>
        <Button
          className="h-11 px-4"
          aria-pressed={showPreview}
          onClick={() => setShowPreview((v) => !v)}
        >
          {showPreview ? t("adminMenu.preview.hide") : t("adminMenu.preview.show")}
        </Button>
        <Button className="h-11 px-4" disabled={!menu} onClick={() => setShowPlans(true)}>
          {t("adminMenu.plans.button")}
        </Button>
        <Button className="h-11 px-4" disabled={!menu} onClick={() => setShowGroups(true)}>
          {t("adminMenu.optionGroups.button")}
        </Button>
        <Button className="h-11 px-4" disabled={!menu} onClick={() => setAddingCategory(true)}>
          + {t("adminMenu.addCategory")}
        </Button>
        <Button
          variant="dark"
          className="h-11 px-4"
          disabled={!menu}
          onClick={() => {
            // An item needs a category: with none yet, start by creating one.
            if (!hasCategories) setAddingCategory(true);
            else setEditor({ session: ++editorSessions, mode: "add" });
          }}
        >
          + {t("adminMenu.addItem")}
        </Button>
        <LangToggle />
      </PageHeader>
      <section className="min-h-0 flex-1 overflow-y-auto bg-canvas p-4 sm:p-6">
        <div
          className={
            showPreview
              ? "lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-start lg:gap-6"
              : undefined
          }
        >
          {showPreview && (
            <div className="mb-6 flex justify-center lg:sticky lg:top-0 lg:order-2 lg:mb-0">
              <CustomerPreview ref={preview} plans={plans} />
            </div>
          )}
          <div className="min-w-0 lg:order-1">
            {error && (
              <div className="mb-4">
                <Banner>{error}</Banner>
              </div>
            )}
            {!menu ? (
              <Spinner label={t("common.loading")} />
            ) : !hasCategories ? (
              <div className="flex flex-col items-center gap-3 rounded-[12px] border border-dashed border-line bg-white p-10 text-center">
                <p className="text-[15px] text-muted">{t("adminMenu.noCategories")}</p>
                <Button
                  variant="dark"
                  className="h-12 px-5"
                  onClick={() => setAddingCategory(true)}
                >
                  + {t("adminMenu.addCategory")}
                </Button>
              </div>
            ) : (
              <div className="space-y-6">
                {menu.categories.map((c, ci) => (
                  <div key={c.id}>
                    <div className="mb-2 flex flex-wrap items-center gap-2">
                      <h2 className={`text-[16px] font-bold ${c.isActive ? "" : "text-muted"}`}>
                        {pickName(c.name, locale)}
                      </h2>
                      {!c.isActive && (
                        <span className="rounded-full bg-chip px-2 py-0.5 text-[11px] font-semibold text-muted">
                          {t("adminMenu.hidden")}
                        </span>
                      )}
                      <span className="ml-auto flex items-center gap-1">
                        <IconButton
                          label={t("adminMenu.moveUp")}
                          disabled={ci === 0}
                          onClick={() =>
                            reorder(
                              menu.categories.map((x) => x.id),
                              ci,
                              -1,
                              "/menu/categories/order",
                              "categoryIds",
                            )
                          }
                        >
                          ↑
                        </IconButton>
                        <IconButton
                          label={t("adminMenu.moveDown")}
                          disabled={ci === menu.categories.length - 1}
                          onClick={() =>
                            reorder(
                              menu.categories.map((x) => x.id),
                              ci,
                              1,
                              "/menu/categories/order",
                              "categoryIds",
                            )
                          }
                        >
                          ↓
                        </IconButton>
                        <Button
                          className="h-8 px-3 text-[12px]"
                          onClick={() => setEditingCategory(c)}
                        >
                          {t("adminMenu.edit")}
                        </Button>
                      </span>
                    </div>
                    {c.items.length === 0 ? (
                      <p className="rounded-[12px] border border-dashed border-line bg-white px-4 py-3 text-[13px] text-muted">
                        {t("adminMenu.emptyCategory")}
                      </p>
                    ) : (
                      <ul className="divide-y divide-line-soft rounded-[12px] border border-line bg-white">
                        {c.items.map((i, ii) => (
                          <li
                            key={i.id}
                            className="flex flex-wrap items-center gap-3 px-4 py-3 sm:gap-4"
                          >
                            <span className="flex flex-col">
                              <IconButton
                                label={t("adminMenu.moveUp")}
                                disabled={ii === 0}
                                onClick={() =>
                                  reorder(
                                    c.items.map((x) => x.id),
                                    ii,
                                    -1,
                                    `/menu/categories/${c.id}/items/order`,
                                    "itemIds",
                                  )
                                }
                              >
                                ↑
                              </IconButton>
                              <IconButton
                                label={t("adminMenu.moveDown")}
                                disabled={ii === c.items.length - 1}
                                onClick={() =>
                                  reorder(
                                    c.items.map((x) => x.id),
                                    ii,
                                    1,
                                    `/menu/categories/${c.id}/items/order`,
                                    "itemIds",
                                  )
                                }
                              >
                                ↓
                              </IconButton>
                            </span>
                            <MenuItemImage
                              image={i.image}
                              name={pickName(i.name, locale)}
                              className="size-14 rounded-[10px]"
                              letterClassName="text-[20px]"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="text-[15px] font-medium">
                                {i.name.ja}
                                {i.name.en ? (
                                  <span className="ml-2 text-[13px] text-muted">{i.name.en}</span>
                                ) : null}
                              </p>
                              <p className="text-[12px] text-muted">
                                {i.takeoutAvailable
                                  ? t("adminMenu.taxSummary", {
                                      dineIn: ratePercent(i.taxRateBp),
                                      takeout: ratePercent(i.takeoutTaxRateBp),
                                    })
                                  : t("adminMenu.taxSummaryDineInOnly", {
                                      dineIn: ratePercent(i.taxRateBp),
                                    })}
                                {!i.image && (
                                  <span className="ml-2">· {t("adminMenu.photo.none")}</span>
                                )}
                              </p>
                              {(i.tags.length > 0 || i.optionGroups.length > 0) && (
                                <p className="mt-0.5 flex flex-wrap gap-1 text-[11px] font-semibold">
                                  {i.tags.map((tag) => (
                                    <span
                                      key={tag}
                                      className="rounded-full bg-brand-tint px-1.5 text-brand-dark"
                                    >
                                      {t(`menuTags.${tag}`)}
                                    </span>
                                  ))}
                                  {i.optionGroups.length > 0 && (
                                    <span className="rounded-full bg-chip px-1.5 text-ink-2">
                                      {i.optionGroups
                                        .map((g) => pickName(g.name, locale))
                                        .join(" · ")}
                                    </span>
                                  )}
                                </p>
                              )}
                              {menus.length > 0 && i.isActive && (
                                <p className="mt-0.5 text-[12px]">
                                  {menusOf(i.id).length === 0 ? (
                                    <span className="font-semibold text-brand-dark">
                                      {t("adminMenu.onNoMenu")}
                                    </span>
                                  ) : (
                                    <span className="text-ink-2">
                                      {menusOf(i.id)
                                        .map((m) => menuName(m.name, locale))
                                        .join(" · ")}
                                    </span>
                                  )}
                                </p>
                              )}
                            </div>
                            <span className="w-24 text-right text-[15px] font-semibold">
                              {formatYen(i.priceYen, locale)}
                            </span>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={i.isAvailable}
                              onClick={() =>
                                void run(() =>
                                  staffApi.send("PATCH", `/menu/items/${i.id}/availability`, {
                                    isAvailable: !i.isAvailable,
                                  }),
                                )
                              }
                              className={`h-9 w-28 rounded-full text-[13px] font-semibold ${i.isAvailable ? "bg-brand-tint text-brand" : "bg-chip text-muted"}`}
                            >
                              {i.isAvailable ? t("adminMenu.available") : t("adminMenu.soldOut")}
                            </button>
                            <Button
                              className="h-9 px-3 text-[13px]"
                              aria-label={t("adminMenu.editNamed", {
                                name: pickName(i.name, locale),
                              })}
                              onClick={() =>
                                setEditor({ session: ++editorSessions, mode: "edit", itemId: i.id })
                              }
                            >
                              {t("adminMenu.edit")}
                            </Button>
                            <ConfirmButton
                              className="h-9 px-3 text-[13px] text-brand"
                              label={t("adminMenu.deleteItem")}
                              message={t("adminMenu.deleteItemConfirm", {
                                name: pickName(i.name, locale),
                              })}
                              confirmLabel={t("adminMenu.deleteItem")}
                              cancelLabel={t("common.cancel")}
                              onConfirm={() =>
                                void run(() =>
                                  staffApi.send("DELETE", `/menu/items/${i.id}`, {
                                    version: i.version,
                                  }),
                                )
                              }
                            />
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>
      {showPlans && menu && (
        <PlansDialog
          plans={plans}
          menu={menu}
          onClose={() => setShowPlans(false)}
          onChanged={async () => {
            await loadPlans();
            preview.current?.refresh();
          }}
        />
      )}
      {editor && menu && (editor.mode === "add" || editing) && (
        <ItemDialog
          key={editor.session}
          menu={menu}
          menus={menus}
          optionGroups={optionGroups}
          item={editing}
          onClose={() => setEditor(null)}
          onSaved={async (itemId, photoFailed) => {
            const fresh = await load();
            await loadMenus();
            await loadGroups();
            // The item was saved but its photo was not: keep the dialog open on that item so it can be retried.
            if (photoFailed && fresh) setEditor({ session: editor.session, mode: "edit", itemId });
            else setEditor(null);
          }}
        />
      )}
      {showGroups && (
        <OptionGroupsDialog
          groups={optionGroups}
          onClose={() => setShowGroups(false)}
          onChanged={async () => {
            await loadGroups();
            await load();
          }}
        />
      )}
      {editingCategory && (
        <CategoryDialog
          category={editingCategory}
          nextSortOrder={editingCategory.sortOrder}
          onClose={() => setEditingCategory(null)}
          onSaved={async () => {
            await load();
            setEditingCategory(null);
          }}
        />
      )}
      {addingCategory && menu && (
        <CategoryDialog
          // New categories go to the end: the API defaults to sort order 0, which would put them first.
          nextSortOrder={Math.max(-1, ...menu.categories.map((c) => c.sortOrder)) + 1}
          onClose={() => setAddingCategory(false)}
          onSaved={async () => {
            await load();
            setAddingCategory(false);
          }}
        />
      )}
    </>
  );
}

function IconButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
  children: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex size-8 items-center justify-center rounded-[8px] text-[14px] text-muted hover:bg-chip disabled:opacity-25"
    >
      {children}
    </button>
  );
}

function CategoryDialog({
  category,
  nextSortOrder,
  onClose,
  onSaved,
}: {
  /** Editing an existing category (rename, show/hide, delete); omitted = create. */
  category?: MenuCategoryDto;
  nextSortOrder: number;
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const t = useTranslations();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(e: FormSubmitEvent) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setSaving(true);
    setError(null);
    try {
      if (category)
        await staffApi.send("PATCH", `/menu/categories/${category.id}`, {
          nameJa: field(form, "nameJa"),
          nameEn: field(form, "nameEn") || null,
          isActive: form.get("isActive") === "on",
        });
      else
        await staffApi.send("POST", "/menu/categories", {
          nameJa: field(form, "nameJa"),
          nameEn: field(form, "nameEn") || null,
          sortOrder: nextSortOrder,
        });
    } catch (err) {
      setError(t(errorKey(err)));
      setSaving(false);
      return;
    }
    await onSaved();
  }

  const inputClass = "mt-1 h-11 w-full rounded-[10px] border border-line px-3";
  return (
    <Dialog
      title={category ? t("adminMenu.editCategory") : t("adminMenu.addCategory")}
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <form onSubmit={(e) => void save(e)} className="space-y-3">
        <label className="block text-[14px] font-medium">
          {t("adminMenu.categoryNameJa")}
          <input
            name="nameJa"
            required
            maxLength={60}
            autoFocus
            defaultValue={category?.name.ja ?? ""}
            className={inputClass}
          />
        </label>
        <label className="block text-[14px] font-medium">
          {t("adminMenu.categoryNameEn")}
          <input
            name="nameEn"
            maxLength={60}
            defaultValue={category?.name.en ?? ""}
            className={inputClass}
          />
        </label>
        {category && (
          <label className="flex items-center gap-2 text-[14px]">
            <input type="checkbox" name="isActive" defaultChecked={category.isActive} />
            {t("adminMenu.categoryVisible")}
          </label>
        )}
        {category && (
          <button
            type="button"
            disabled={saving || category.items.length > 0}
            onClick={() => {
              setSaving(true);
              staffApi
                .send("DELETE", `/menu/categories/${category.id}`)
                .then(onSaved)
                .catch((err: unknown) => {
                  setError(t(errorKey(err)));
                  setSaving(false);
                });
            }}
            className="text-[13px] font-semibold text-brand-dark disabled:text-muted"
          >
            {category.items.length > 0
              ? t("adminMenu.deleteCategoryNotEmpty")
              : t("adminMenu.deleteCategory")}
          </button>
        )}
        {error && <Banner>{error}</Banner>}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <Button className="h-12" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="dark" className="h-12" disabled={saving}>
            {category ? t("common.save") : t("adminMenu.create")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ItemDialog({
  menu,
  menus,
  optionGroups,
  item,
  onClose,
  onSaved,
}: {
  menu: StaffMenuResponse;
  menus: MenuDto[];
  optionGroups: MenuOptionGroupAdminDto[];
  item: MenuItemDto | null;
  onClose: () => void;
  onSaved: (itemId: string, photoFailed: boolean) => Promise<void>;
}) {
  const t = useTranslations();
  const locale = useLocale();
  const [photo, setPhoto] = useState<PhotoChange>({ kind: "keep" });
  const [progress, setProgress] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nameForAlt, setNameForAlt] = useState(item ? pickName(item.name, locale) : "");
  // A new item joins the all-day style menus by default; the manager can choose others.
  const [menuIds, setMenuIds] = useState<string[]>(() =>
    menus.filter((m) => m.isActive && m.availabilityMode === "operating_hours").map((m) => m.id),
  );
  const [tags, setTags] = useState<MenuItemTag[]>(item?.tags ?? []);
  const [allergens, setAllergens] = useState<Allergen[]>(item?.allergens ?? []);
  // Attached groups in attachment (display) order.
  const [groupIds, setGroupIds] = useState<string[]>(item?.optionGroups.map((g) => g.id) ?? []);
  const toggle = <T,>(list: T[], value: T, on: boolean) =>
    on ? [...list, value] : list.filter((x) => x !== value);

  async function save(e: FormSubmitEvent) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    setSaving(true);
    setError(null);

    let itemId = item?.id ?? null;
    try {
      await resolveTaxRate(form, "taxRateId");
      await resolveTaxRate(form, "takeoutTaxRateId");
      const fields = {
        ...readFields(form),
        descriptionJa: field(form, "descriptionJa") || null,
        descriptionEn: field(form, "descriptionEn") || null,
        tags,
        allergens,
        optionGroupIds: groupIds,
      };
      if (!item) {
        itemId = (
          await staffApi.send<{ id: string }>("POST", "/menu/items", { ...fields, menuIds })
        ).id;
      } else {
        await staffApi.send("PUT", `/menu/items/${item.id}`, {
          ...fields,
          // Values this dialog does not edit are sent unchanged (position is kept when omitted).
          code: item.code,
          version: item.version,
        });
      }
    } catch (err) {
      setError(t(errorKey(err)));
      setSaving(false);
      return;
    }
    if (!itemId) return;

    try {
      if (photo.kind === "set") {
        setProgress(0);
        await staffApi.upload(`/menu/items/${itemId}/image`, photo.file, photo.contentType, (p) =>
          setProgress(p),
        );
      } else if (photo.kind === "remove") {
        await staffApi.send("DELETE", `/menu/items/${itemId}/image`);
      }
    } catch (err) {
      setError(t("adminMenu.photo.savedWithoutPhoto", { reason: t(photoErrorKey(err)) }));
      setProgress(null);
      setSaving(false);
      await onSaved(itemId, true);
      return;
    }
    setProgress(null);
    setSaving(false);
    await onSaved(itemId, false);
  }

  const inputClass = "mt-1 h-11 w-full rounded-[10px] border border-line px-3";
  return (
    <Dialog
      title={item ? t("adminMenu.editItem") : t("adminMenu.addItem")}
      onClose={() => {
        if (!saving) onClose();
      }}
      wide
    >
      <form onSubmit={(e) => void save(e)} className="space-y-3">
        <MenuPhotoField
          current={item?.image ?? null}
          value={photo}
          onChange={setPhoto}
          name={nameForAlt}
          progress={progress}
          disabled={saving}
        />
        <label className="block text-[14px] font-medium">
          {t("adminMenu.nameJa")}
          <input
            name="nameJa"
            required
            maxLength={80}
            defaultValue={item?.name.ja ?? ""}
            onChange={(e) => {
              if (locale === "ja" || !nameForAlt) setNameForAlt(e.currentTarget.value);
            }}
            className={inputClass}
          />
        </label>
        <label className="block text-[14px] font-medium">
          {t("adminMenu.nameEn")}
          <input
            name="nameEn"
            maxLength={80}
            defaultValue={item?.name.en ?? ""}
            onChange={(e) => {
              if (locale === "en") setNameForAlt(e.currentTarget.value);
            }}
            className={inputClass}
          />
        </label>
        <label className="block text-[14px] font-medium">
          {t("adminMenu.price")}
          <input
            name="priceYen"
            type="number"
            min={0}
            max={10000000}
            step={1}
            required
            defaultValue={item?.priceYen}
            className={inputClass}
          />
        </label>
        <label className="block text-[14px] font-medium">
          {t("adminMenu.descriptionJa")}
          <textarea
            name="descriptionJa"
            maxLength={300}
            rows={2}
            defaultValue={item?.description.ja ?? ""}
            className="mt-1 w-full rounded-[10px] border border-line px-3 py-2"
          />
        </label>
        <label className="block text-[14px] font-medium">
          {t("adminMenu.descriptionEn")}
          <textarea
            name="descriptionEn"
            maxLength={300}
            rows={2}
            defaultValue={item?.description.en ?? ""}
            className="mt-1 w-full rounded-[10px] border border-line px-3 py-2"
          />
        </label>
        <label className="block text-[14px] font-medium">
          {t("adminMenu.category")}
          <select name="categoryId" defaultValue={item?.categoryId} className={inputClass}>
            {menu.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {pickName(c.name, locale)}
              </option>
            ))}
          </select>
        </label>
        <TaxRateField
          name="taxRateId"
          label={t("adminMenu.tax")}
          rates={menu.taxRates}
          defaultValue={item?.taxRateId ?? byRateDesc(menu.taxRates)[0]?.id ?? CUSTOM_TAX}
          inputClass={inputClass}
        />
        <TaxRateField
          name="takeoutTaxRateId"
          label={t("adminMenu.takeoutTax")}
          rates={menu.taxRates}
          defaultValue={
            item && !item.takeoutAvailable ? NO_TAKEOUT : (item?.takeoutTaxRateId ?? "")
          }
          sameAsDineIn
          inputClass={inputClass}
        />
        <fieldset>
          <legend className="text-[14px] font-medium">{t("adminMenu.optionGroups.attach")}</legend>
          {optionGroups.length === 0 ? (
            <p className="mt-1 text-[12px] text-muted">{t("adminMenu.optionGroups.noneYet")}</p>
          ) : (
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              {optionGroups.map((g) => {
                const at = groupIds.indexOf(g.id);
                return (
                  <button
                    key={g.id}
                    type="button"
                    aria-pressed={at >= 0}
                    onClick={() => setGroupIds((cur) => toggle(cur, g.id, at < 0))}
                    className={`rounded-full border px-3 py-1.5 text-[13px] font-semibold ${at >= 0 ? "border-ink bg-ink text-white" : "border-line text-ink-2"}`}
                  >
                    {at >= 0 && <span className="mr-1 tabular-nums">{at + 1}.</span>}
                    {pickName(g.name, locale)}
                    {g.isRequired && <span className="ml-1 text-[11px] opacity-70">*</span>}
                  </button>
                );
              })}
            </div>
          )}
        </fieldset>
        <fieldset>
          <legend className="text-[14px] font-medium">{t("adminMenu.tags")}</legend>
          <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
            {MENU_ITEM_TAGS.map((tag) => (
              <label key={tag} className="flex items-center gap-1.5 text-[14px]">
                <input
                  type="checkbox"
                  checked={tags.includes(tag)}
                  onChange={(e) => setTags((cur) => toggle(cur, tag, e.target.checked))}
                />
                {t(`menuTags.${tag}`)}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset>
          <legend className="text-[14px] font-medium">{t("allergens.title")}</legend>
          <div className="mt-1.5 grid grid-cols-3 gap-x-3 gap-y-1 sm:grid-cols-4">
            {ALLERGENS.map((a, index) => (
              <label
                key={a}
                className={`flex items-center gap-1.5 text-[13px] ${index < MANDATORY_ALLERGEN_COUNT ? "font-semibold" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={allergens.includes(a)}
                  onChange={(e) => setAllergens((cur) => toggle(cur, a, e.target.checked))}
                />
                {t(`allergens.${a}`)}
              </label>
            ))}
          </div>
          <p className="mt-1 text-[12px] text-muted">{t("adminMenu.allergenHint")}</p>
        </fieldset>
        {!item && menus.length > 0 && (
          <fieldset className="space-y-1.5">
            <legend className="text-[14px] font-medium">{t("adminMenu.menus")}</legend>
            {menus.map((m) => (
              <label key={m.id} className="flex items-center gap-2 text-[14px]">
                <input
                  type="checkbox"
                  checked={menuIds.includes(m.id)}
                  onChange={(e) =>
                    setMenuIds((cur) =>
                      e.target.checked ? [...cur, m.id] : cur.filter((x) => x !== m.id),
                    )
                  }
                />
                {menuName(m.name, locale)}
                {!m.isActive && (
                  <span className="text-[12px] text-muted">({t("menuSchedule.inactive")})</span>
                )}
              </label>
            ))}
            {menuIds.length === 0 && (
              <p className="text-[12px] font-semibold text-brand-dark">{t("adminMenu.onNoMenu")}</p>
            )}
          </fieldset>
        )}
        {error && <Banner>{error}</Banner>}
        <div className="grid grid-cols-2 gap-2 pt-1">
          <Button className="h-12" onClick={onClose} disabled={saving}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="dark" className="h-12" disabled={saving}>
            {item ? t("common.save") : t("adminMenu.create")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** A tax-rate select over the store's rates, plus "Other rate" which reveals a percentage input. */
function TaxRateField({
  name,
  label,
  rates,
  defaultValue,
  sameAsDineIn = false,
  inputClass,
}: {
  name: string;
  label: string;
  rates: StaffMenuResponse["taxRates"];
  defaultValue: string;
  sameAsDineIn?: boolean;
  inputClass: string;
}) {
  const t = useTranslations();
  const [value, setValue] = useState(defaultValue);
  return (
    <div className="space-y-2">
      <label className="block text-[14px] font-medium">
        {label}
        <select
          name={name}
          value={value}
          onChange={(e) => setValue(e.currentTarget.value)}
          className={inputClass}
        >
          {sameAsDineIn && <option value="">{t("adminMenu.sameAsDineIn")}</option>}
          {byRateDesc(rates).map((r) => (
            <option key={r.id} value={r.id}>
              {ratePercent(r.rateBp)}% ({r.code})
            </option>
          ))}
          <option value={CUSTOM_TAX}>{t("adminMenu.customTax")}</option>
          {sameAsDineIn && <option value={NO_TAKEOUT}>{t("adminMenu.noTakeout")}</option>}
        </select>
      </label>
      {value === CUSTOM_TAX && (
        <label className="block text-[13px] font-medium text-ink-2">
          {t("adminMenu.customTaxPercent")}
          <div className="relative">
            <input
              name={`${name}Custom`}
              type="number"
              inputMode="decimal"
              min={0}
              max={100}
              step={0.01}
              required
              autoFocus
              className={`${inputClass} pr-9`}
            />
            <span className="pointer-events-none absolute top-1/2 right-3 mt-0.5 -translate-y-1/2 text-muted">
              %
            </span>
          </div>
          <span className="mt-1 block text-[12px] font-normal text-muted">
            {t("adminMenu.customTaxHint")}
          </span>
        </label>
      )}
    </div>
  );
}
