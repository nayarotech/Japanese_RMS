/**
 * Real RMS screenshots (public/product). Captured from the running product with the seeded demo store
 * ("デモ食堂"). Nothing here is mocked up: every image is the actual UI. See apps/marketing/README.md, "Screenshots".
 */
export type Screen = {
  src: string;
  width: number;
  height: number;
  alt: { ja: string; en: string };
};

const s = (src: string, width: number, height: number, ja: string, en: string): Screen => ({
  src: `/product/${src}`,
  width,
  height,
  alt: { ja, en },
});

export const screens = {
  pos: s(
    "pos.png",
    2360,
    1640,
    "POSの注文入力画面。料理の写真付きメニューと、テーブルA-3の現在の注文・合計5,170円",
    "POS order entry: photo menu on the left, table A-3's current order and ¥5,170 total on the right",
  ),
  checkout: s(
    "checkout.png",
    2360,
    1640,
    "会計画面。お支払い金額1,450円、お預かり5,000円、お釣り3,550円とテンキー",
    "Checkout: ¥1,450 due, ¥5,000 received, ¥3,550 change, with a numeric keypad",
  ),
  kitchen: s(
    "kitchen.png",
    2560,
    1600,
    "キッチン画面。テーブルごとの注文票に「麺かため」などの要望ラベルと、品目ごとの完成ボタン",
    "Kitchen display: one ticket per table, request labels such as “firm noodles”, and a Done button per item",
  ),
  floor: s(
    "floor.png",
    780,
    1688,
    "ホールスタッフ用のスマートフォン画面。提供待ち9品、テーブルA-1の料理に提供済みボタン",
    "Floor staff phone view: 9 dishes ready to serve, with Served buttons for table A-1",
  ),
  tables: s(
    "tables.png",
    2880,
    1800,
    "テーブルマップ。使用中・空席・会計待ちの状態と、選択中テーブルA-3の合計3,310円",
    "Table map with in-use, free and awaiting-checkout tables, and table A-3 selected (¥3,310)",
  ),
  menuAdmin: s(
    "menu-admin.png",
    2880,
    1800,
    "メニュー管理画面。料理写真、店内10%・持ち帰り8%の税率、販売中・売り切れの切り替え",
    "Menu management: dish photos, 10% dine-in / 8% takeout tax rates, and an on-sale / sold-out toggle",
  ),
  schedule: s(
    "menus-schedule.png",
    2880,
    1800,
    "メニュー・提供時間の画面。ランチ11:00〜15:00、ディナー17:00〜23:00、終日メニュー",
    "Menus and times: Lunch 11:00–15:00, Dinner 17:00–23:00 and an all-day menu",
  ),
  online: s(
    "online.png",
    2880,
    1800,
    "ネット注文の管理画面。調理中のお持ち帰り注文と、承認待ちの配達注文",
    "Online orders: a takeout order being prepared and a delivery order waiting for approval",
  ),
  onlineMain: s(
    "online-main.png",
    2580,
    1800,
    "ネット注文の管理画面。調理中のお持ち帰り注文と、承認待ちの配達注文",
    "Online orders: a takeout order being prepared and a delivery order waiting for approval",
  ),
  qrMenu: s(
    "qr-menu.png",
    780,
    1688,
    "お客様のスマートフォンに表示されるテーブルQRメニュー。料理写真と価格、テーブルA-3",
    "Table QR menu on a guest's phone: dish photos and prices for table A-3",
  ),
  qrStatus: s(
    "qr-status.png",
    780,
    1688,
    "お客様側の注文状況画面。品目ごとの調理中・準備完了と、現在のご利用金額3,310円",
    "Guest order status: each dish shown as cooking or ready, with the running total of ¥3,310",
  ),
  store: s(
    "store.png",
    780,
    1688,
    "ネット注文の店舗ページ。お持ち帰り・配達の切り替え、受取時間、ランチ・ディナーの表示",
    "Online ordering page: takeout or delivery, pickup time, and lunch / dinner menus",
  ),
  journeyMenu: s(
    "journey-1-menu.png",
    780,
    975,
    "テーブルQRメニューのカテゴリと料理一覧",
    "Table QR menu categories and dishes",
  ),
  journeyCart: s(
    "journey-2-cart.png",
    780,
    975,
    "注文内容の画面で、醤油ラーメンに「麺かため」の要望を入力しているところ",
    "Order basket with the request “firm noodles” typed for the shoyu ramen",
  ),
  journeyPos: s(
    "journey-3-pos.png",
    608,
    760,
    "テーブルマップの詳細欄。テーブルA-3の人数・着席時刻・伝票番号・合計",
    "Table detail on the map: guests, seated time, slip number and total for A-3",
  ),
  journeyKitchen: s(
    "journey-4-kitchen.png",
    806,
    1008,
    "キッチン画面のテーブルA-3の注文票。「麺かため」ラベル付きの醤油ラーメン",
    "Kitchen ticket for table A-3, with the shoyu ramen labelled “firm noodles”",
  ),
  journeyFloor: s(
    "journey-5-floor.png",
    780,
    975,
    "ホール画面のテーブルA-3。提供待ちの料理と提供済みボタン",
    "Floor view for table A-3: dishes ready to serve with Served buttons",
  ),
  journeyCheckout: s(
    "journey-6-checkout.png",
    1278,
    1598,
    "会計画面のお預かり金額とお釣り、テンキー",
    "Checkout: cash received, change due and keypad",
  ),
} satisfies Record<string, Screen>;

export type ScreenKey = keyof typeof screens;
