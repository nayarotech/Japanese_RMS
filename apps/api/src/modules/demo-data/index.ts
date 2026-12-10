/**
 * demo-data: fills the CURRENT branch with a realistic Japanese izakaya / 定食 menu so every feature can be tried at
 * once: categories, dishes with ja/en names and descriptions, tags, allergens, option groups (ご飯の量, 麺のかたさ,
 * トッピング ...), a scheduled lunch menu with lunch prices, 食べ放題 / 飲み放題 plans and tables (only when the branch
 * has few). Prices are tax-inclusive integer yen: food 10% dine-in / 8% takeout, alcohol 10% / 10%.
 *
 * Photos (Wikimedia Commons, freely licensed, credits in assets/demo-photos/CREDITS.md) are attached by the route
 * after this transaction commits, through the normal menu-photo pipeline (validated and re-encoded to WebP).
 *
 * Additive only: nothing existing is changed or deleted. Runs once per branch (items carry codes DEMO-xxx); a second
 * run only adds photos the demo dishes are missing. Disabled when APP_ENV=production.
 */
import type { Tx } from "../../infrastructure/database/db.js";
import { Errors } from "../../shared/errors/app-error.js";
import type { StaffContext } from "../../shared/types/access-context.js";
import { recordAudit } from "../audit/index.js";
import {
  assignNewItem,
  createCategory,
  createMenu,
  createMenuItem,
  createOptionGroup,
  createPlan,
} from "../menus/index.js";
import { ensureTaxRate } from "../restaurants/index.js";
import { createTable } from "../tables/index.js";

type GroupKey = "rice" | "noodle" | "topping" | "spice" | "yakitori" | "sake" | "size";

const GROUPS: Record<
  GroupKey,
  {
    nameJa: string;
    nameEn: string;
    min: number;
    max: number;
    options: [string, string, number, boolean?][];
  }
> = {
  rice: {
    nameJa: "ご飯の量",
    nameEn: "Rice portion",
    min: 1,
    max: 1,
    options: [
      ["少なめ", "Small", -50],
      ["並", "Regular", 0, true],
      ["大盛り", "Large", 100],
      ["特盛", "Extra large", 200],
    ],
  },
  noodle: {
    nameJa: "麺のかたさ",
    nameEn: "Noodle firmness",
    min: 1,
    max: 1,
    options: [
      ["やわらかめ", "Soft", 0],
      ["普通", "Regular", 0, true],
      ["かため", "Firm", 0],
    ],
  },
  topping: {
    nameJa: "トッピング",
    nameEn: "Toppings",
    min: 0,
    max: 3,
    options: [
      ["味玉", "Seasoned egg", 120],
      ["チャーシュー追加", "Extra chashu pork", 250],
      ["のり", "Nori seaweed", 80],
      ["ねぎ増し", "Extra green onion", 60],
    ],
  },
  spice: {
    nameJa: "辛さ",
    nameEn: "Spice level",
    min: 1,
    max: 1,
    options: [
      ["ひかえめ", "Mild", 0],
      ["普通", "Medium", 0, true],
      ["激辛", "Extra hot", 50],
    ],
  },
  yakitori: {
    nameJa: "味付け",
    nameEn: "Seasoning",
    min: 1,
    max: 1,
    options: [
      ["タレ", "Sweet soy glaze (tare)", 0, true],
      ["塩", "Salt", 0],
    ],
  },
  sake: {
    nameJa: "飲み方",
    nameEn: "Serving",
    min: 1,
    max: 1,
    options: [
      ["冷や", "Chilled", 0, true],
      ["常温", "Room temperature", 0],
      ["熱燗", "Hot", 0],
    ],
  },
  size: {
    nameJa: "サイズ",
    nameEn: "Size",
    min: 1,
    max: 1,
    options: [
      ["レギュラー", "Regular", 0, true],
      ["ラージ", "Large", 150],
    ],
  },
};

interface DemoItem {
  ja: string;
  /** File name (without .jpg) in apps/api/assets/demo-photos (see CREDITS.md there). */
  photo?: string;
  en: string;
  dJa: string;
  dEn: string;
  price: number;
  tags?: string[];
  allergens?: string[];
  groups?: GroupKey[];
  /** Price on the lunch menu (lunch-set category only). */
  lunchPrice?: number;
  inEatPlan?: boolean;
  inDrinkPlan?: boolean;
}

type TaxKind = "food" | "alcohol";

const CATEGORIES: {
  ja: string;
  en: string;
  tax: TaxKind;
  lunchOnly?: boolean;
  items: DemoItem[];
}[] = [
  {
    ja: "ランチ定食",
    en: "Lunch Sets",
    tax: "food",
    lunchOnly: true,
    items: [
      {
        ja: "唐揚げ定食",
        photo: "karaage-teishoku",
        en: "Karaage Set",
        dJa: "自家製タレに漬け込んだ鶏の唐揚げ。ご飯・味噌汁・小鉢付き。",
        dEn: "House-marinated fried chicken with rice, miso soup and a side dish.",
        price: 980,
        lunchPrice: 880,
        tags: ["popular"],
        allergens: ["chicken", "wheat", "soybean"],
        groups: ["rice"],
      },
      {
        ja: "焼き魚定食（さば）",
        photo: "saba-teishoku",
        en: "Grilled Mackerel Set",
        dJa: "脂ののったさばの塩焼き。ご飯・味噌汁・漬物付き。",
        dEn: "Salt-grilled mackerel with rice, miso soup and pickles.",
        price: 1080,
        lunchPrice: 980,
        allergens: ["mackerel", "soybean"],
        groups: ["rice"],
      },
      {
        ja: "日替わり定食",
        photo: "teishoku",
        en: "Today's Set",
        dJa: "日替わりのおかずに、ご飯・味噌汁・小鉢付き。内容はスタッフにお尋ねください。",
        dEn: "Daily main dish with rice, miso soup and a side. Please ask our staff.",
        price: 900,
        lunchPrice: 850,
        tags: ["recommended"],
        allergens: ["wheat", "soybean"],
        groups: ["rice"],
      },
    ],
  },
  {
    ja: "前菜・おつまみ",
    en: "Starters",
    tax: "food",
    items: [
      {
        ja: "枝豆",
        photo: "edamame",
        en: "Edamame",
        dJa: "塩ゆでした枝豆。ビールのお供に。",
        dEn: "Lightly salted boiled soybeans.",
        price: 480,
        tags: ["popular"],
        allergens: ["soybean"],
        inEatPlan: true,
      },
      {
        ja: "冷奴",
        photo: "hiyayakko",
        en: "Chilled Tofu",
        dJa: "なめらかな絹豆腐に薬味をのせて。",
        dEn: "Silken tofu with ginger, green onion and bonito flakes.",
        price: 420,
        allergens: ["soybean"],
        inEatPlan: true,
      },
      {
        ja: "和風サラダ",
        photo: "salad",
        en: "Japanese Salad",
        dJa: "季節の野菜とごまドレッシング。",
        dEn: "Seasonal greens with sesame dressing.",
        price: 680,
        allergens: ["sesame", "soybean", "egg"],
        inEatPlan: true,
      },
      {
        ja: "刺身三点盛り",
        photo: "sashimi",
        en: "Sashimi Trio",
        dJa: "本日おすすめの鮮魚を三種盛り合わせ。",
        dEn: "Chef's selection of three kinds of fresh sashimi.",
        price: 1480,
        tags: ["recommended"],
        allergens: ["salmon", "mackerel", "squid"],
      },
    ],
  },
  {
    ja: "焼き鳥",
    en: "Yakitori",
    tax: "food",
    items: [
      {
        ja: "もも（2本）",
        photo: "yakitori-momo",
        en: "Chicken Thigh (2 skewers)",
        dJa: "ジューシーな鶏ももを炭火で。",
        dEn: "Juicy chicken thigh grilled over charcoal.",
        price: 380,
        allergens: ["chicken", "soybean", "wheat"],
        groups: ["yakitori"],
        inEatPlan: true,
      },
      {
        ja: "ねぎま（2本）",
        photo: "negima",
        en: "Chicken & Leek (2 skewers)",
        dJa: "鶏ももと長ねぎを交互に。",
        dEn: "Chicken thigh and Japanese leek.",
        price: 380,
        allergens: ["chicken", "soybean", "wheat"],
        groups: ["yakitori"],
        inEatPlan: true,
      },
      {
        ja: "つくね（2本）",
        photo: "tsukune",
        en: "Chicken Meatball (2 skewers)",
        dJa: "軟骨入りの自家製つくね。",
        dEn: "House-made chicken meatballs with cartilage.",
        price: 420,
        tags: ["popular"],
        allergens: ["chicken", "egg", "soybean", "wheat"],
        groups: ["yakitori"],
        inEatPlan: true,
      },
      {
        ja: "焼き鳥盛り合わせ（5本）",
        photo: "yakitori-platter",
        en: "Yakitori Platter (5 skewers)",
        dJa: "店主おまかせの5本盛り。",
        dEn: "Chef's choice of five skewers.",
        price: 1280,
        tags: ["recommended"],
        allergens: ["chicken", "soybean", "wheat"],
        groups: ["yakitori"],
      },
    ],
  },
  {
    ja: "揚げ物",
    en: "Fried",
    tax: "food",
    items: [
      {
        ja: "鶏の唐揚げ",
        photo: "karaage",
        en: "Karaage Fried Chicken",
        dJa: "外はカリッと中はジューシー。レモン付き。",
        dEn: "Crispy outside, juicy inside. Served with lemon.",
        price: 680,
        tags: ["popular"],
        allergens: ["chicken", "wheat", "soybean"],
        inEatPlan: true,
      },
      {
        ja: "えびフライ",
        photo: "ebi-fry",
        en: "Fried Shrimp",
        dJa: "大ぶりのえびを自家製タルタルで。",
        dEn: "Large shrimp with house-made tartar sauce.",
        price: 880,
        allergens: ["shrimp", "wheat", "egg"],
      },
      {
        ja: "揚げ出し豆腐",
        photo: "agedashi-tofu",
        en: "Agedashi Tofu",
        dJa: "揚げた豆腐にだしあんをかけて。",
        dEn: "Deep-fried tofu in a light dashi broth.",
        price: 580,
        allergens: ["soybean", "wheat"],
        inEatPlan: true,
      },
      {
        ja: "フライドポテト",
        photo: "french-fries",
        en: "French Fries",
        dJa: "揚げたてを塩で。",
        dEn: "Freshly fried, lightly salted.",
        price: 450,
        inEatPlan: true,
      },
    ],
  },
  {
    ja: "ご飯・麺",
    en: "Rice & Noodles",
    tax: "food",
    items: [
      {
        ja: "親子丼",
        photo: "oyakodon",
        en: "Oyakodon",
        dJa: "鶏肉と玉子をだしで煮てご飯にのせました。",
        dEn: "Chicken and egg simmered in dashi over rice.",
        price: 950,
        allergens: ["chicken", "egg", "wheat", "soybean"],
        groups: ["rice"],
      },
      {
        ja: "海鮮丼",
        photo: "kaisendon",
        en: "Seafood Rice Bowl",
        dJa: "まぐろ・サーモン・いくら・えびをたっぷり。",
        dEn: "Tuna, salmon, salmon roe and shrimp over sushi rice.",
        price: 1680,
        tags: ["recommended"],
        allergens: ["salmon", "salmon_roe", "shrimp", "soybean"],
        groups: ["rice"],
      },
      {
        ja: "醤油ラーメン",
        photo: "shoyu-ramen",
        en: "Shoyu Ramen",
        dJa: "鶏ガラと魚介のあっさり醤油スープ。",
        dEn: "Light soy broth of chicken and seafood.",
        price: 880,
        tags: ["popular"],
        allergens: ["wheat", "soybean", "pork", "egg", "chicken"],
        groups: ["noodle", "topping"],
        inEatPlan: true,
      },
      {
        ja: "担々麺",
        photo: "tantanmen",
        en: "Tantanmen",
        dJa: "ごまの香る濃厚スープにラー油の辛さ。",
        dEn: "Rich sesame broth with chili oil.",
        price: 980,
        tags: ["spicy"],
        allergens: ["wheat", "sesame", "pork", "soybean", "peanut"],
        groups: ["spice", "noodle", "topping"],
        inEatPlan: true,
      },
      {
        ja: "焼きおにぎり（2個）",
        photo: "yaki-onigiri",
        en: "Grilled Rice Balls (2)",
        dJa: "醤油を塗って香ばしく焼きました。",
        dEn: "Rice balls brushed with soy sauce and grilled.",
        price: 480,
        allergens: ["soybean", "wheat"],
        inEatPlan: true,
      },
    ],
  },
  {
    ja: "デザート",
    en: "Desserts",
    tax: "food",
    items: [
      {
        ja: "抹茶アイス",
        photo: "matcha-ice-cream",
        en: "Matcha Ice Cream",
        dJa: "京都産抹茶を使った濃厚アイス。",
        dEn: "Rich ice cream made with Kyoto matcha.",
        price: 380,
        allergens: ["milk"],
        inEatPlan: true,
      },
      {
        ja: "わらび餅",
        photo: "warabimochi",
        en: "Warabi Mochi",
        dJa: "きな粉と黒蜜でどうぞ。",
        dEn: "Bracken-starch mochi with roasted soy flour and brown sugar syrup.",
        price: 450,
        allergens: ["soybean"],
        inEatPlan: true,
      },
      {
        ja: "季節のパフェ",
        photo: "parfait",
        en: "Seasonal Parfait",
        dJa: "旬のフルーツをたっぷり使ったパフェ。",
        dEn: "Parfait with plenty of seasonal fruit.",
        price: 780,
        tags: ["new"],
        allergens: ["milk", "egg", "wheat", "peach"],
      },
    ],
  },
  {
    ja: "ソフトドリンク",
    en: "Soft Drinks",
    tax: "food",
    items: [
      {
        ja: "烏龍茶",
        photo: "oolong-tea",
        en: "Oolong Tea",
        dJa: "すっきりとした味わい。",
        dEn: "Refreshing oolong tea.",
        price: 330,
        groups: ["size"],
        inDrinkPlan: true,
      },
      {
        ja: "オレンジジュース",
        photo: "orange-juice",
        en: "Orange Juice",
        dJa: "果汁100%。",
        dEn: "100% orange juice.",
        price: 380,
        allergens: ["orange"],
        groups: ["size"],
        inDrinkPlan: true,
      },
      {
        ja: "コーラ",
        photo: "cola",
        en: "Cola",
        dJa: "よく冷えたコーラ。",
        dEn: "Ice-cold cola.",
        price: 380,
        groups: ["size"],
        inDrinkPlan: true,
      },
    ],
  },
  {
    ja: "アルコール",
    en: "Alcohol",
    tax: "alcohol",
    items: [
      {
        ja: "生ビール（中）",
        photo: "draft-beer",
        en: "Draft Beer (Medium)",
        dJa: "キンキンに冷えた生ビール。",
        dEn: "Ice-cold draft beer.",
        price: 580,
        tags: ["popular"],
        allergens: ["wheat"],
        inDrinkPlan: true,
      },
      {
        ja: "ハイボール",
        photo: "highball",
        en: "Highball",
        dJa: "ウイスキーを炭酸で割った定番。",
        dEn: "Whisky and soda.",
        price: 480,
        inDrinkPlan: true,
      },
      {
        ja: "レモンサワー",
        photo: "lemon-sour",
        en: "Lemon Sour",
        dJa: "生レモンを搾った自家製サワー。",
        dEn: "House-made shochu sour with fresh lemon.",
        price: 450,
        tags: ["recommended"],
        inDrinkPlan: true,
      },
      {
        ja: "日本酒（一合）",
        photo: "sake",
        en: "Sake (180 ml)",
        dJa: "季節の地酒。冷や・常温・熱燗からお選びください。",
        dEn: "Seasonal local sake, served chilled, at room temperature or hot.",
        price: 680,
        groups: ["sake"],
      },
    ],
  },
];

const TABLES: { name: string; capacity: number; area: string }[] = [
  ...[1, 2, 3, 4, 5, 6].map((n) => ({ name: `T${String(n)}`, capacity: 4, area: "テーブル" })),
  ...[1, 2, 3, 4].map((n) => ({ name: `C${String(n)}`, capacity: 1, area: "カウンター" })),
  ...[1, 2].map((n) => ({ name: `座敷${String(n)}`, capacity: 6, area: "座敷" })),
];

export interface DemoDataResult {
  /** Photos to attach after the seed commits (the photo pipeline runs its own transactions). */
  photos: { itemId: string; photo: string }[];
  categories: number;
  items: number;
  optionGroups: number;
  plans: number;
  menus: number;
  tables: number;
}

/** Picks a menu name that is not taken at this branch. */
async function freeMenuName(tx: Tx, locationId: string, base: string): Promise<string> {
  const rows = await tx
    .selectFrom("menus")
    .select("name_ja")
    .where("location_id", "=", locationId)
    .execute();
  const taken = new Set(rows.map((r) => r.name_ja.trim().toLowerCase()));
  for (let i = 1; i < 20; i++) {
    const name = i === 1 ? base : `${base} ${String(i)}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
  return `${base} ${String(Date.now())}`;
}

/**
 * Demo dishes (DEMO-xxx, still at this branch) that have no photo, with the photo each should get. Lets a branch
 * seeded before photos existed (or where a photo failed) be completed without seeding twice.
 */
export async function missingDemoPhotos(
  tx: Tx,
  locationId: string,
): Promise<{ itemId: string; photo: string }[]> {
  const byCode = new Map<string, string>();
  let n = 0;
  for (const c of CATEGORIES)
    for (const i of c.items) {
      n++;
      if (i.photo) byCode.set(`DEMO-${String(n).padStart(3, "0")}`, i.photo);
    }
  const rows = await tx
    .selectFrom("menu_items as m")
    .leftJoin("menu_item_images as img", (j) =>
      j.onRef("img.menu_item_id", "=", "m.id").on("img.status", "=", "active"),
    )
    .select(["m.id", "m.code"])
    .where("m.location_id", "=", locationId)
    .where("m.code", "like", "DEMO-%")
    .where("img.id", "is", null)
    .execute();
  return rows.flatMap((r) => {
    const photo = r.code ? byCode.get(r.code) : undefined;
    return photo ? [{ itemId: r.id, photo }] : [];
  });
}

export interface MenuResetResult {
  /** Dishes removed outright. */
  deletedItems: number;
  /** Deleted dishes whose rows stay only for past orders / photo records (shown nowhere). */
  keptForHistory: number;
}

/**
 * Fresh start: clears this branch's menu (categories, dishes, option groups, menus, plans, storefront picks) so the
 * demo can be seeded onto an empty menu. Tables, tax rates, settings, orders and sales are kept.
 *
 * History is never lost: a dish that appears on a past order, or has a photo record, is marked deleted (shown nowhere)
 * rather than removed, so receipts and sales keep their link. A plan that has been used is
 * deactivated. Refused while any table is open (the menu would change under seated guests).
 */
export async function resetBranchMenu(tx: Tx, ctx: StaffContext): Promise<MenuResetResult> {
  const loc = ctx.locationId;
  const open = await tx
    .selectFrom("table_sessions")
    .select("id")
    .where("location_id", "=", loc)
    .where("status", "in", ["open", "bill_requested"])
    .limit(1)
    .executeTakeFirst();
  if (open) throw Errors.conflict("open_tables", "Close all open tables before starting fresh");

  // Plans: delete unused ones; a used plan stays (history) but is turned off.
  const usedPlans = tx
    .selectFrom("table_session_plans")
    .select("plan_id")
    .where("location_id", "=", loc);
  await tx
    .deleteFrom("menu_plans")
    .where("location_id", "=", loc)
    .where("id", "not in", usedPlans)
    .execute();
  await tx
    .updateTable("menu_plans")
    .set({ is_active: false })
    .where("location_id", "=", loc)
    .execute();
  await tx.deleteFrom("menu_plan_items").where("location_id", "=", loc).execute();

  // Option groups (their options and item links cascade; order lines keep their own snapshot).
  await tx.deleteFrom("menu_option_groups").where("location_id", "=", loc).execute();
  // Menus (schedules and item assignments cascade) and storefront picks.
  await tx.deleteFrom("menus").where("location_id", "=", loc).execute();
  await tx.deleteFrom("storefront_featured_items").where("location_id", "=", loc).execute();

  // Dishes: mark deleted what history refers to, remove the rest.
  const items = await tx
    .selectFrom("menu_items as m")
    .select([
      "m.id",
      (eb) =>
        eb
          .or([
            eb.exists(
              eb
                .selectFrom("order_items as oi")
                .select("oi.id")
                .whereRef("oi.menu_item_id", "=", "m.id"),
            ),
            eb.exists(
              eb
                .selectFrom("menu_item_images as img")
                .select("img.id")
                .whereRef("img.menu_item_id", "=", "m.id"),
            ),
          ])
          .as("keep"),
    ])
    .where("m.location_id", "=", loc)
    .where("m.deleted_at", "is", null)
    .execute();
  const keep = items.filter((i) => i.keep).map((i) => i.id);
  const drop = items.filter((i) => !i.keep).map((i) => i.id);

  if (keep.length > 0) {
    // Gone from every screen; the rows stay only so past receipts and sales keep their link.
    await tx
      .updateTable("menu_items")
      .set((eb) => ({
        deleted_at: new Date(),
        is_active: false,
        is_available: false,
        code: null,
        version: eb("version", "+", 1),
        updated_at: new Date(),
      }))
      .where("id", "in", keep)
      .execute();
    // Retire their photos: the image sweeper then removes the stored files.
    await tx
      .updateTable("menu_item_images")
      .set({ status: "retired", retired_at: new Date() })
      .where("menu_item_id", "in", keep)
      .where("status", "=", "active")
      .execute();
  }
  if (drop.length > 0) {
    await tx.deleteFrom("menu_item_translations").where("menu_item_id", "in", drop).execute();
    await tx.deleteFrom("menu_items").where("id", "in", drop).execute();
  }

  // Categories: removed, or marked deleted when deleted dishes still point at them.
  const referenced = tx
    .selectFrom("menu_items")
    .select("category_id")
    .where("location_id", "=", loc);
  await tx
    .updateTable("menu_categories")
    .set({ deleted_at: new Date(), is_active: false })
    .where("location_id", "=", loc)
    .where("deleted_at", "is", null)
    .where("id", "in", referenced)
    .execute();
  const unreferenced = tx
    .selectFrom("menu_categories")
    .select("id")
    .where("location_id", "=", loc)
    .where("id", "not in", referenced);
  await tx
    .deleteFrom("menu_category_translations")
    .where("category_id", "in", unreferenced)
    .execute();
  await tx
    .deleteFrom("menu_categories")
    .where("location_id", "=", loc)
    .where("id", "not in", referenced)
    .execute();

  const result = { deletedItems: drop.length, keptForHistory: keep.length };
  await recordAudit(tx, ctx, {
    action: "demo_data.menu_reset",
    targetType: "location",
    targetId: loc,
    metadata: result,
  });
  return result;
}

export async function seedDemoData(tx: Tx, ctx: StaffContext): Promise<DemoDataResult> {
  const present = await tx
    .selectFrom("menu_items")
    .select("id")
    .where("location_id", "=", ctx.locationId)
    .where("code", "like", "DEMO-%")
    .limit(1)
    .executeTakeFirst();
  if (present)
    throw Errors.conflict("demo_data_present", "Demo data has already been added to this branch");

  const [std, reduced] = await Promise.all([
    ensureTaxRate(tx, ctx.tenantId, ctx.locationId, 1000),
    ensureTaxRate(tx, ctx.tenantId, ctx.locationId, 800),
  ]);
  const tax: Record<TaxKind, { dineIn: string; takeout: string }> = {
    food: { dineIn: std.id, takeout: reduced.id },
    alcohol: { dineIn: std.id, takeout: std.id },
  };

  const groupIds = {} as Record<GroupKey, string>;
  for (const [key, g] of Object.entries(GROUPS) as [GroupKey, (typeof GROUPS)[GroupKey]][]) {
    groupIds[key] = await createOptionGroup(tx, ctx.tenantId, ctx.locationId, {
      nameJa: g.nameJa,
      nameEn: g.nameEn,
      minSelect: g.min,
      maxSelect: g.max,
      options: g.options.map(([ja, en, delta, def]) => ({
        nameJa: ja,
        nameEn: en,
        priceDeltaYen: delta,
        isDefault: def ?? false,
      })),
    });
  }

  // Grand menu: items join every active "operating hours" menu; create one when the branch has none.
  const allDay = await tx
    .selectFrom("menus")
    .select("id")
    .where("location_id", "=", ctx.locationId)
    .where("is_active", "=", true)
    .where("availability_mode", "=", "operating_hours")
    .executeTakeFirst();
  let menus = 0;
  if (!allDay) {
    await createMenu(tx, ctx, {
      nameJa: await freeMenuName(tx, ctx.locationId, "グランドメニュー"),
      nameEn: "Grand Menu",
      menuType: "all_day",
      availabilityMode: "operating_hours",
      isActive: true,
      displayOrder: 0,
      schedules: [],
      itemIds: [],
    });
    menus++;
  }

  let n = 0;
  let items = 0;
  const lunchItems: { id: string; price: number }[] = [];
  const photos: DemoDataResult["photos"] = [];
  const eatPlan: string[] = [];
  const drinkPlan: string[] = [];
  for (const c of CATEGORIES) {
    const categoryId = await createCategory(tx, ctx.tenantId, ctx.locationId, {
      nameJa: c.ja,
      nameEn: c.en,
    });
    for (const i of c.items) {
      n++;
      const id = await createMenuItem(tx, ctx.tenantId, ctx.locationId, {
        categoryId,
        code: `DEMO-${String(n).padStart(3, "0")}`,
        priceYen: i.price,
        taxRateId: tax[c.tax].dineIn,
        takeoutTaxRateId: tax[c.tax].takeout,
        nameJa: i.ja,
        nameEn: i.en,
        descriptionJa: i.dJa,
        descriptionEn: i.dEn,
        tags: i.tags ?? [],
        allergens: i.allergens ?? [],
        optionGroupIds: (i.groups ?? []).map((g) => groupIds[g]),
      });
      items++;
      if (i.photo) photos.push({ itemId: id, photo: i.photo });
      if (c.lunchOnly) lunchItems.push({ id, price: i.lunchPrice ?? i.price });
      else await assignNewItem(tx, ctx, id, undefined);
      if (i.inEatPlan) eatPlan.push(id);
      if (i.inDrinkPlan) drinkPlan.push(id);
    }
  }

  // Lunch: 11:00–15:00 every day, with lunch prices (time-of-day pricing).
  await createMenu(tx, ctx, {
    nameJa: await freeMenuName(tx, ctx.locationId, "ランチ定食"),
    nameEn: "Lunch Sets",
    descriptionJa: "11:00〜15:00 限定",
    descriptionEn: "11:00–15:00 only",
    menuType: "lunch",
    availabilityMode: "scheduled",
    isActive: true,
    displayOrder: 1,
    schedules: [0, 1, 2, 3, 4, 5, 6].map((d) => ({
      dayOfWeek: d,
      startTime: "11:00",
      endTime: "15:00",
      isActive: true,
    })),
    itemIds: lunchItems.map((i) => i.id),
    itemPrices: Object.fromEntries(lunchItems.map((i) => [i.id, i.price])),
  });
  menus++;

  await createPlan(tx, ctx.tenantId, ctx.locationId, {
    nameJa: "食べ放題 90分",
    nameEn: "All-you-can-eat 90 min",
    descriptionJa: "対象のお料理が90分食べ放題（ラストオーダー30分前）",
    descriptionEn: "Selected dishes, unlimited for 90 minutes (last order 30 min before end)",
    pricePerPersonYen: 3980,
    taxRateId: std.id,
    durationMinutes: 90,
    lastOrderMinutes: 30,
    sortOrder: 0,
    itemIds: eatPlan,
  });
  await createPlan(tx, ctx.tenantId, ctx.locationId, {
    nameJa: "飲み放題 120分",
    nameEn: "All-you-can-drink 120 min",
    descriptionJa: "生ビール・サワー・ソフトドリンクが120分飲み放題",
    descriptionEn: "Draft beer, sours and soft drinks for 120 minutes",
    pricePerPersonYen: 1650,
    taxRateId: std.id,
    durationMinutes: 120,
    lastOrderMinutes: 20,
    sortOrder: 1,
    itemIds: drinkPlan,
  });

  // Tables only for a branch that has hardly any (never duplicates a name).
  let tables = 0;
  const existing = await tx
    .selectFrom("restaurant_tables")
    .select("name")
    .where("location_id", "=", ctx.locationId)
    .execute();
  if (existing.length < 4) {
    const names = new Set(existing.map((t) => t.name));
    let sort = existing.length;
    for (const t of TABLES) {
      if (names.has(t.name)) continue;
      await createTable(tx, ctx, { ...t, sortOrder: sort++ });
      tables++;
    }
  }

  const result: DemoDataResult = {
    photos,
    categories: CATEGORIES.length,
    items,
    optionGroups: Object.keys(GROUPS).length,
    plans: 2,
    menus,
    tables,
  };
  await recordAudit(tx, ctx, {
    action: "demo_data.seeded",
    targetType: "location",
    targetId: ctx.locationId,
    metadata: { ...result, photos: photos.length },
  });
  return result;
}
