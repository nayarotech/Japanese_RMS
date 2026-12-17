/**
 * @restaurant-platform/contracts: wire types shared by the web app and the API (JSON shapes; dates are ISO strings).
 * Identifiers only for features/permissions; the API decides what is allowed.
 */

export type Locale = "ja" | "en";
export type StaffRole = "owner" | "manager" | "cashier" | "waiter" | "kitchen";
export type OrderSource = "STAFF_POS" | "TABLE_QR" | "ONLINE_PICKUP" | "ONLINE_DELIVERY";
export type TableSessionStatus = "open" | "bill_requested" | "closed";
export type KitchenItemStatus = "queued" | "preparing" | "ready" | "served" | "voided";
export type KitchenTicketStatus = "new" | "preparing" | "ready" | "served" | "voided";

export interface ApiErrorBody {
  error: { code: string; message: string; requestId: string; details?: Record<string, unknown> };
}

export interface PublicBrand {
  displayName: string;
  shortMark: string;
  primaryColor: string;
  supportEmail: string | null;
  supportPhone: string | null;
}

export interface StaffSessionInfo {
  user: { id: string; displayName: string };
  role: StaffRole;
  permissions: string[];
  location: { id: string; name: string; timeZone: string };
  features: string[];
  brand: PublicBrand;
  csrfToken: string;
}

export interface LocalizedName {
  ja: string;
  en: string | null;
}

/**
 * Menu item photo: delivery URLs and dimensions only (never binaries or storage credentials).
 * `thumbUrl` (longest side about 320 px) is for menu lists, QR menus and POS tiles; `url` (up to 1200 px) for
 * large previews. Both are WebP and immutable (a new photo always gets a new URL).
 */
export interface MenuImageDto {
  url: string;
  thumbUrl: string;
  width: number;
  height: number;
  thumbWidth: number;
  thumbHeight: number;
}

/**
 * Upload rules for menu photos (the API enforces them; the web app checks them first for instant feedback).
 * Upload: `PUT /api/v1/menu/items/:id/image` with the raw file bytes as the body and one of these content types.
 */
export const MENU_IMAGE_ACCEPTED_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type MenuImageSourceType = (typeof MENU_IMAGE_ACCEPTED_TYPES)[number];
/** Default server limit (`MENU_IMAGE_MAX_BYTES`). */
export const MENU_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

// ---------------------------------------------------------------- options, tags, allergens

/** Display tags of a menu item (shown as badges: おすすめ / 人気 / 新商品 / 辛い). */
export const MENU_ITEM_TAGS = ["recommended", "popular", "new", "spicy"] as const;
export type MenuItemTag = (typeof MENU_ITEM_TAGS)[number];

/** Allergens of the Japanese Food Labeling Standard: 8 mandatory (特定原材料) first, then the 20 recommended. */
export const ALLERGENS = [
  "shrimp",
  "crab",
  "walnut",
  "wheat",
  "buckwheat",
  "egg",
  "milk",
  "peanut",
  "almond",
  "abalone",
  "squid",
  "salmon_roe",
  "orange",
  "cashew",
  "kiwi",
  "beef",
  "sesame",
  "salmon",
  "mackerel",
  "soybean",
  "chicken",
  "banana",
  "pork",
  "matsutake",
  "peach",
  "yam",
  "apple",
  "gelatin",
] as const;
export type Allergen = (typeof ALLERGENS)[number];
export const MANDATORY_ALLERGEN_COUNT = 8;

export interface MenuOptionDto {
  id: string;
  name: LocalizedName;
  /** Integer yen added to the item price (may be negative). */
  priceDeltaYen: number;
  isDefault: boolean;
  isAvailable: boolean;
}

/**
 * An option group as attached to an item. Required when `minSelect >= 1`; single choice (radio) when
 * `maxSelect === 1`, otherwise checkboxes.
 */
export interface MenuOptionGroupDto {
  id: string;
  name: LocalizedName;
  minSelect: number;
  maxSelect: number;
  isRequired: boolean;
  options: MenuOptionDto[];
}

/** Admin view of a reusable group (`GET /menu/option-groups`). */
export interface MenuOptionGroupAdminDto extends MenuOptionGroupDto {
  isActive: boolean;
  sortOrder: number;
  version: number;
  itemIds: string[];
}

export interface MenuOptionGroupInputDto {
  nameJa: string;
  nameEn: string | null;
  minSelect: number;
  maxSelect: number;
  isActive?: boolean;
  options: {
    id?: string;
    nameJa: string;
    nameEn: string | null;
    priceDeltaYen: number;
    isDefault?: boolean;
    isAvailable?: boolean;
  }[];
}

/** A chosen option snapshotted on an order line (names and price at order time). */
export interface OrderLineOptionDto {
  groupNameJa: string;
  groupNameEn: string | null;
  nameJa: string;
  nameEn: string | null;
  priceDeltaYen: number;
}

export interface MenuItemDto {
  id: string;
  categoryId: string;
  code: string | null;
  name: LocalizedName;
  description: { ja: string | null; en: string | null };
  priceYen: number;
  taxRateBp: number;
  taxRateId: string;
  /** Takeout/delivery tax rate (null = same as dine-in). */
  takeoutTaxRateId: string | null;
  takeoutTaxRateBp: number;
  /** False = dine-in only: hidden from online ordering, refused on takeout/delivery orders. */
  takeoutAvailable: boolean;
  isAvailable: boolean;
  isActive: boolean;
  sortOrder: number;
  version: number;
  /** Primary photo, or null (clients show a placeholder). */
  image: MenuImageDto | null;
  tags: MenuItemTag[];
  allergens: Allergen[];
  /** Attached option groups in display order (customer/POS views: active groups only). */
  optionGroups: (MenuOptionGroupDto & { isActive?: boolean; sortOrder?: number })[];
}

export interface MenuCategoryDto {
  id: string;
  name: LocalizedName;
  sortOrder: number;
  /** False = hidden from the POS and customers (admin still sees it). */
  isActive: boolean;
  items: MenuItemDto[];
}

export interface StaffMenuResponse {
  categories: MenuCategoryDto[];
  taxRates: { id: string; code: string; rateBp: number }[];
}

// ---------------------------------------------------------------- menu scheduling (Lunch / Dinner / All-Day / custom)

/** Display label only: behaviour comes from `MenuAvailabilityMode`. */
export type MenuTypeLabel = "breakfast" | "lunch" | "dinner" | "all_day" | "custom";
/** "scheduled": own weekly windows. "operating_hours": whenever the ordering channel is operating. */
export type MenuAvailabilityMode = "operating_hours" | "scheduled";
export type OrderingContext = "DINE_IN_QR" | "STAFF_POS" | "ONLINE_PICKUP" | "ONLINE_DELIVERY";

/** A weekly window in the branch's time zone: start-inclusive, end-exclusive; end <= start = ends the next day. */
export interface MenuScheduleWindowDto {
  dayOfWeek: number; // 0 = Sunday
  startTime: string; // "HH:MM"
  endTime: string; // "HH:MM" ("24:00" = midnight)
  isActive: boolean;
  isOvernight?: boolean;
}

export interface MenuDto {
  id: string;
  name: LocalizedName;
  description: { ja: string | null; en: string | null };
  menuType: MenuTypeLabel;
  availabilityMode: MenuAvailabilityMode;
  isActive: boolean;
  displayOrder: number;
  version: number;
  updatedAt: string;
  schedules: MenuScheduleWindowDto[];
  /** Assigned menu items in display order (the same item may be on several menus). */
  itemIds: string[];
  /** Item id -> price on THIS menu, for items priced differently here (others use the item's normal price). */
  itemPrices: Record<string, number>;
}

export interface MenusResponse {
  menus: MenuDto[];
  /** Active items on no menu: they cannot be ordered anywhere. */
  unassignedItemIds: string[];
}

export interface MenuInputDto {
  nameJa: string;
  nameEn: string | null;
  descriptionJa: string | null;
  descriptionEn: string | null;
  menuType: MenuTypeLabel;
  availabilityMode: MenuAvailabilityMode;
  isActive: boolean;
  displayOrder: number;
  schedules: Omit<MenuScheduleWindowDto, "isOvernight">[];
  itemIds: string[];
  /** Item id -> price on this menu; omitted/null = the item's normal price. */
  itemPrices?: Record<string, number | null>;
}

/** Server-resolved menu availability for one service time (customer menus, POS, admin preview). */
export interface MenuAvailabilityDto {
  context: OrderingContext;
  serviceTime: string;
  timeZone: string;
  /** Refresh at this instant: the set of available menus changes then (null = not within a week). */
  nextChangeAt: string | null;
  /** The store is closed: menus are shown for browsing only. */
  browseOnly: boolean;
  menus: {
    id: string;
    name: LocalizedName;
    description: { ja: string | null; en: string | null };
    menuType: MenuTypeLabel;
    isAvailable: boolean;
    availableUntil: string | null;
    nextAvailableAt: string | null;
    /** Item ids of this menu in menu order (empty while the menu is unavailable). */
    itemIds: string[];
  }[];
}

/** `GET /menu/orderable`: what the POS can send to the kitchen right now. */
export interface StaffOrderableMenuResponse {
  categories: MenuCategoryDto[];
  availability: MenuAvailabilityDto;
}

/** `GET /menus/preview`: an admin preview for a chosen local day and time. Never affects ordering. */
export interface MenuPreviewResponse {
  preview: true;
  at: string;
  timeZone: string;
  dineIn: MenuAvailabilityDto;
  online: MenuAvailabilityDto | null;
}

export interface FloorTableDto {
  id: string;
  name: string;
  area: string | null;
  capacity: number;
  isActive: boolean;
  sortOrder: number;
  version: number;
  state: "free" | "occupied" | "bill_requested";
  session: {
    id: string;
    status: TableSessionStatus;
    guestCount: number;
    slipNo: number;
    openedAt: string;
    assignedWaiterId: string | null;
    subtotalYen: number;
    itemCount: number;
    readyCount: number;
    /** Set while a guest's 呼び出し (call staff) is unanswered. */
    staffCalledAt: string | null;
    plan: { name: LocalizedName; endsAt: string; lastOrderAt: string; phase: PlanPhase } | null;
  } | null;
}

// ---------------------------------------------------------------- time-limited plans (食べ放題 / 飲み放題)

/** running → last_order (ラストオーダー, guests may still order) → ended (guest ordering locked). */
export type PlanPhase = "running" | "last_order" | "ended";

export interface MenuPlanDto {
  id: string;
  name: LocalizedName;
  description: { ja: string | null; en: string | null };
  /** Tax-inclusive integer yen per person. */
  pricePerPersonYen: number;
  taxRateId: string;
  taxRateBp: number;
  durationMinutes: number;
  /** The last-order warning starts this many minutes before the end. */
  lastOrderMinutes: number;
  isActive: boolean;
  sortOrder: number;
  version: number;
  itemIds: string[];
}

export interface MenuPlansResponse {
  plans: MenuPlanDto[];
}

export interface MenuPlanInputDto {
  nameJa: string;
  nameEn?: string | null;
  descriptionJa?: string | null;
  descriptionEn?: string | null;
  pricePerPersonYen: number;
  taxRateId: string;
  durationMinutes: number;
  lastOrderMinutes: number;
  isActive?: boolean;
  sortOrder?: number;
  itemIds: string[];
}

/** A plan running on a table (staff view). Name, price, persons and tax rate are snapshots. */
export interface SessionPlanDto {
  id: string;
  planId: string;
  name: LocalizedName;
  pricePerPersonYen: number;
  persons: number;
  taxRateBp: number;
  startedAt: string;
  lastOrderAt: string;
  endsAt: string;
  phase: PlanPhase;
  version: number;
  itemIds: string[];
}

/** What guests see about their table's plan. */
export interface PublicPlanDto {
  name: LocalizedName;
  startedAt: string;
  lastOrderAt: string;
  endsAt: string;
  phase: PlanPhase;
}

export interface TableSessionDto {
  id: string;
  tableId: string;
  tableName: string;
  status: TableSessionStatus;
  guestCount: number;
  slipNo: number;
  assignedWaiterId: string | null;
  openedBy: string;
  openedAt: string;
  closedAt: string | null;
  version: number;
}

export interface OrderItemDto {
  id: string;
  /** null for a plan charge line. */
  menuItemId: string | null;
  /** "plan": the 食べ放題 charge (price per person x persons); "item": a dish. */
  lineKind: "item" | "plan";
  /** Set on the plan charge and on dishes ordered under the plan (¥0). */
  sessionPlanId: string | null;
  nameJa: string;
  nameEn: string | null;
  unitPriceYen: number;
  /** Item price before options at order time (null for lines older than options). */
  basePriceYen: number | null;
  options: OrderLineOptionDto[];
  quantity: number;
  lineTotalYen: number;
  taxRateBp: number;
  note: string | null;
  status: "active" | "voided";
  kitchenItemId: string | null;
  kitchenStatus: KitchenItemStatus | null;
  version: number;
}

export interface OrderDto {
  id: string;
  orderNo: number;
  source: OrderSource;
  createdAt: string;
  items: OrderItemDto[];
}

export interface BillDto {
  tableSessionId: string;
  lines: {
    orderItemId: string;
    orderNo: number;
    nameJa: string;
    nameEn: string | null;
    note: string | null;
    options: OrderLineOptionDto[];
    lineKind: "item" | "plan";
    /** A dish ordered under a plan (¥0). */
    inPlan: boolean;
    unitPriceYen: number;
    quantity: number;
    lineTotalYen: number;
    taxRateBp: number;
  }[];
  subtotalYen: number;
  taxBreakdown: { rateBp: number; baseYen: number; taxYen: number }[];
  taxTotalYen: number;
  totalYen: number;
  pricesIncludeTax: boolean;
}

export interface SessionDetailResponse {
  session: TableSessionDto;
  orders: OrderDto[];
  bill: BillDto;
  plan: SessionPlanDto | null;
  serverTime: string;
}

export interface KitchenOptionDto {
  nameJa: string;
  nameEn: string | null;
}

export interface KitchenItemDto {
  id: string;
  orderItemId: string;
  nameJa: string;
  nameEn: string | null;
  quantity: number;
  note: string | null;
  /** Chosen options (大盛り, ねぎ抜き ...), names only. */
  options: KitchenOptionDto[];
  status: KitchenItemStatus;
  version: number;
}

export interface KitchenTicketDto {
  id: string;
  orderId: string;
  orderNo: number;
  /** Null for online (pickup/delivery) tickets, which are shown by order number. */
  tableSessionId: string | null;
  tableName: string | null;
  /** Pickup time / estimated delivery time for online tickets. */
  dueAt: string | null;
  source: OrderSource;
  status: KitchenTicketStatus;
  createdAt: string;
  items: KitchenItemDto[];
}

export interface ReadyItemDto {
  kitchenItemId: string;
  ticketId: string;
  tableSessionId: string;
  tableName: string;
  nameJa: string;
  nameEn: string | null;
  quantity: number;
  note: string | null;
  readyAt: string;
}

/** One outstanding dine-in dish on the Floor board (ready, or still with the kitchen). */
export interface FloorItemDto {
  kitchenItemId: string;
  ticketId: string;
  orderNo: number;
  tableSessionId: string;
  tableName: string;
  nameJa: string;
  nameEn: string | null;
  quantity: number;
  note: string | null;
  options: KitchenOptionDto[];
  status: "queued" | "preparing" | "ready";
  orderedAt: string;
  startedAt: string | null;
  readyAt: string | null;
  /** Pickup acknowledgement (the item stays "ready" until it is served). */
  pickedUp: { at: string; byUserId: string; byName: string } | null;
}

export interface FloorTableServiceDto {
  tableSessionId: string;
  tableId: string;
  tableName: string;
  status: "open" | "bill_requested";
  guestCount: number;
  openedAt: string;
  assignedWaiterId: string | null;
  /** Portions (quantities). */
  readyCount: number;
  preparingCount: number;
  servedCount: number;
  /** A guest's unanswered 呼び出し (call staff). */
  staffCalledAt: string | null;
}

/** GET /floor/board: the waiter dashboard, read from PostgreSQL (no money, no customer data). */
export interface FloorBoardResponse {
  serverTime: string;
  counts: { ready: number; preparing: number; activeTables: number };
  ready: FloorItemDto[];
  preparing: FloorItemDto[];
  tables: FloorTableServiceDto[];
}

export interface CheckoutResultDto {
  paymentId: string;
  receiptId: string;
  receiptNo: number;
  amountDueYen: number;
  amountReceivedYen: number;
  changeYen: number;
  /**
   * What the POS terminal that took the payment should do with its hardware (absent when the request came from a
   * device that is not a registered terminal). Hardware never affects the payment: it is already committed.
   */
  hardware?: PaymentHardwareDto;
}

export interface ReceiptDto {
  id: string;
  receiptNo: number;
  issuedAt: string;
  tableSessionId: string;
  paymentId: string;
  body: {
    brandName: string;
    locationName: string;
    /** Present only on receipts issued with that display option on (Phase 3A); older receipts lack them. */
    restaurantName?: string;
    address?: string;
    phone?: string;
    header: string | null;
    footer: string | null;
    timeZone: string;
    tableName: string;
    slipNo: number;
    issuedAt: string;
    lines: {
      nameJa: string;
      nameEn: string | null;
      note: string | null;
      unitPriceYen: number;
      quantity: number;
      lineTotalYen: number;
      taxRateBp: number;
    }[];
    subtotalYen: number;
    taxBreakdown: { rateBp: number; baseYen: number; taxYen: number }[];
    taxTotalYen: number;
    totalYen: number;
    pricesIncludeTax: boolean;
    payment: { method: "cash"; amountReceivedYen: number; changeYen: number };
  };
  /** Every time this receipt was printed, oldest first (the first non-failed one is the original). */
  prints?: ReceiptPrintDto[];
}

export interface AdminTableDto {
  id: string;
  name: string;
  area: string | null;
  capacity: number;
  isActive: boolean;
  sortOrder: number;
  version: number;
}

/**
 * Restaurant-level presentation of a branch (within the partner brand). All text is plain text: render it as text,
 * never as HTML. Null fields are not configured; fall back to the location name / no image.
 */
export interface StorefrontProfileDto {
  displayName: string | null;
  description: { ja: string | null; en: string | null };
  announcement: { ja: string | null; en: string | null };
  phone: string | null;
  address: { ja: string | null; en: string | null };
  /** #rrggbb with at least 4.5:1 contrast against white (validated by the API). */
  accentColor: string | null;
  logo: MenuImageDto | null;
  cover: MenuImageDto | null;
}

export interface StorefrontSettingsResponse {
  /** 0 until the first save. */
  version: number;
  profile: StorefrontProfileDto;
  featuredItemIds: string[];
}

export const STOREFRONT_MAX_FEATURED = 8;

export interface PublicTableResponse {
  brand: PublicBrand;
  location: { name: string };
  profile: Pick<StorefrontProfileDto, "displayName" | "logo" | "accentColor" | "announcement">;
  table: { name: string };
  orderingEnabled: boolean;
  sessionState: "none" | TableSessionStatus;
  joined: boolean;
  /** Menus available now at this branch (server clock). `menu` holds only their items. */
  availability: MenuAvailabilityDto;
  /** A running plan replaces the menu: only its items, priced ¥0. */
  plan: PublicPlanDto | null;
  serverTime: string;
  /** Set only on the staff preview endpoint: never place orders from it. */
  preview?: true;
  menu: {
    id: string;
    name: LocalizedName;
    items: {
      id: string;
      name: LocalizedName;
      description: { ja: string | null; en: string | null };
      priceYen: number;
      isAvailable: boolean;
      image: MenuImageDto | null;
      tags: MenuItemTag[];
      allergens: Allergen[];
      optionGroups: MenuOptionGroupDto[];
      /** Preview only: an item hidden from guests, shown because the admin asked to see hidden items. */
      isHidden?: true;
    }[];
  }[];
}

export interface GuestSessionResponse {
  table: { name: string };
  sessionStatus: TableSessionStatus;
  staffCalledAt: string | null;
  plan: PublicPlanDto | null;
  serverTime: string;
  csrfToken: string;
  /** Running bill of this dining session (settled with staff at the register). */
  bill: {
    subtotalYen: number;
    taxBreakdown: { rateBp: number; baseYen: number; taxYen: number }[];
    taxTotalYen: number;
    totalYen: number;
    pricesIncludeTax: boolean;
  };
  orders: {
    id: string;
    orderNo: number;
    source: OrderSource;
    createdAt: string;
    items: {
      id: string;
      lineKind: "item" | "plan";
      nameJa: string;
      nameEn: string | null;
      quantity: number;
      note: string | null;
      unitPriceYen: number;
      basePriceYen: number | null;
      lineTotalYen: number;
      options: OrderLineOptionDto[];
      kitchenStatus: KitchenItemStatus | null;
    }[];
  }[];
}

/** Socket.IO event names emitted by the server (payloads are minimal; clients refetch). */
export const REALTIME_EVENTS = [
  "table.session.opened",
  "table.session.updated",
  "table.session.closed",
  "table.staff_called",
  "order.created",
  "order.updated",
  "kitchen.ticket.created",
  "kitchen.item.status_changed",
  "waiter.food.ready",
  "waiter.food.served",
  "waiter.food.picked_up",
  "checkout.completed",
  "menu.availability.changed",
  "online.order.created",
  "online.order.accepted",
  "online.order.rejected",
  "online.order.cancelled",
  "online.order.preparing",
  "online.order.ready",
  "online.order.dispatched",
  "online.order.delivered",
  "online.order.completed",
  "online.order.payment_recorded",
] as const;
export type RealtimeEvent = (typeof REALTIME_EVENTS)[number];

// ---------------------------------------------------------------- online ordering (pickup / delivery)

export type FulfillmentType = "pickup" | "delivery";
export type OnlineOrderStatus =
  | "pending_acceptance"
  | "accepted"
  | "preparing"
  | "ready"
  | "out_for_delivery"
  | "delivered"
  | "completed"
  | "rejected"
  | "cancelled";
export type OnlinePaymentMethod = "pay_on_pickup" | "cash_on_delivery";
export type OnlinePaymentStatus = "unpaid" | "paid" | "refund_required" | "voided";
export type StoreState = "open" | "paused" | "closed" | "unavailable";

export type RejectionReason =
  "store_busy" | "item_unavailable" | "outside_hours" | "cannot_deliver" | "other";
export type CancellationReason =
  "customer_request" | "no_show" | "cannot_fulfill" | "delivery_failed" | "other";

export interface HoursWindowDto {
  weekday: number; // 0 = Sunday
  opensAt: string; // "HH:MM"
  closesAt: string; // "HH:MM" ("24:00" = end of day)
}

export interface FeeTierDto {
  maxDistanceM: number;
  feeYen: number;
  minOrderYen: number;
}

export interface TaxBreakdownDto {
  rateBp: number;
  baseYen: number;
  taxYen: number;
}

export interface StorefrontResponse {
  brand: PublicBrand;
  location: { name: string; timeZone: string };
  profile: StorefrontProfileDto;
  state: StoreState;
  /** Restaurant-chosen featured dishes (ids into `menu`), in display order. Manual selection, not popularity. */
  featuredItemIds: string[];
  hours: HoursWindowDto[];
  minOrderYen?: number;
  checkoutNote?: { ja: string | null; en: string | null };
  pricesIncludeTax?: boolean;
  pickup: {
    prepMinutes: number;
    slots: string[];
    /** Menu ids available at each slot (same order as `slots`). */
    slotMenuIds: string[][];
    paymentMethod: OnlinePaymentMethod;
  } | null;
  delivery: {
    prepMinutes: number;
    radiusM: number;
    tiers: FeeTierDto[];
    /** Store location: centre of the delivery area. */
    center: { latitude: number; longitude: number } | null;
    distanceBasis: "straight_line";
    paymentMethod: OnlinePaymentMethod;
  } | null;
  menu: PublicTableResponse["menu"];
  /** Null when online ordering is unavailable. */
  availability: MenuAvailabilityDto | null;
  /** What `menu` was resolved for: the pickup slot (validated) or delivery now. */
  menuFor: { fulfillmentType: FulfillmentType; pickupTime: string | null } | null;
}

/**
 * Delivery address. Two forms:
 * - Map pin (the storefront's form): `location` is the point the customer placed on the map; it decides the delivery
 *   area and fee. `line1` is the address or landmark text for the rider; postal code / prefecture / city are optional.
 * - Structured Japanese address (no `location`): postal code, prefecture, city and line1 are required and the server
 *   geocodes them (needs GEOCODER_PROVIDER).
 */
export interface DeliveryAddressInput {
  location?: { latitude: number; longitude: number } | null;
  postalCode?: string | null;
  prefecture?: string | null;
  city?: string | null;
  line1: string;
  line2?: string | null;
  instructions?: string | null;
}

export interface OnlineQuoteDto {
  itemsSubtotalYen: number;
  deliveryFeeYen: number;
  taxBreakdown: TaxBreakdownDto[];
  taxTotalYen: number;
  totalYen: number;
  pricesIncludeTax: boolean;
  minimumYen: number;
  meetsMinimum: boolean;
  deliveryDistanceM: number | null;
}

export interface OnlineOrderPlacedDto {
  onlineOrderId: string;
  orderNo: number;
  status: OnlineOrderStatus;
  fulfillmentType: FulfillmentType;
  scheduledFor: string;
  totalYen: number;
  trackingToken: string;
}

export interface OnlineTrackingDto {
  store: { name: string; timeZone: string };
  brand: PublicBrand;
  profile: Pick<StorefrontProfileDto, "displayName" | "logo" | "phone" | "accentColor" | "address">;
  onlineOrderId: string;
  orderNo: number;
  fulfillmentType: FulfillmentType;
  status: OnlineOrderStatus;
  paymentMethod: OnlinePaymentMethod;
  paymentStatus: OnlinePaymentStatus;
  scheduledFor: string;
  createdAt: string;
  rejectionReason: string | null;
  cancellationReason: string | null;
  cancelledBy: "staff" | "customer" | null;
  canCancel: boolean;
  items: {
    id: string;
    nameJa: string;
    nameEn: string | null;
    quantity: number;
    note: string | null;
    unitPriceYen: number;
    lineTotalYen: number;
  }[];
  totals: {
    itemsSubtotalYen: number;
    deliveryFeeYen: number;
    taxBreakdown: TaxBreakdownDto[];
    taxTotalYen: number;
    totalYen: number;
    pricesIncludeTax: boolean;
  };
}

export interface OnlineOrderSummaryDto {
  id: string;
  orderNo: number;
  fulfillmentType: FulfillmentType;
  status: OnlineOrderStatus;
  paymentMethod: OnlinePaymentMethod;
  paymentStatus: OnlinePaymentStatus;
  scheduledFor: string;
  createdAt: string;
  totalYen: number;
  deliveryDistanceM: number | null;
  version: number;
  items: { nameJa: string; nameEn: string | null; quantity: number; note: string | null }[];
}

export interface OnlineOrderListResponse {
  orders: OnlineOrderSummaryDto[];
  ordering: { enabled: boolean; paused: boolean };
}

export interface OnlineOrderDetailDto {
  id: string;
  orderId: string;
  orderNo: number;
  fulfillmentType: FulfillmentType;
  status: OnlineOrderStatus;
  paymentMethod: OnlinePaymentMethod;
  paymentStatus: OnlinePaymentStatus;
  scheduledFor: string;
  createdAt: string;
  itemsSubtotalYen: number;
  deliveryFeeYen: number;
  taxTotalYen: number;
  totalYen: number;
  taxBreakdown: TaxBreakdownDto[];
  pricesIncludeTax: boolean;
  deliveryDistanceM: number | null;
  rejectionReason: string | null;
  cancellationReason: string | null;
  cancelledBy: "staff" | "customer" | null;
  version: number;
  items: {
    id: string;
    nameJa: string;
    nameEn: string | null;
    quantity: number;
    note: string | null;
    unitPriceYen: number;
    lineTotalYen: number;
    taxRateBp: number;
    status: "active" | "voided";
    kitchenStatus: KitchenItemStatus | null;
  }[];
  history: {
    from: OnlineOrderStatus | null;
    to: OnlineOrderStatus;
    actorType: "staff" | "customer" | "system";
    reason: string | null;
    at: string;
  }[];
  payment: {
    paymentId: string;
    method: "cash";
    amountDueYen: number;
    amountReceivedYen: number;
    changeYen: number;
    recordedAt: string;
  } | null;
  canViewContact: boolean;
}

export interface OnlineOrderContactDto {
  name: string;
  phone: string;
  email: string | null;
  address: {
    postalCode: string | null;
    prefecture: string | null;
    city: string | null;
    line1: string | null;
    line2: string | null;
    instructions: string | null;
    /** Where the order goes: the customer's map pin (or the geocoded address). */
    location: { latitude: number; longitude: number } | null;
  } | null;
}

export interface OnlineSettingsDto {
  enabled: boolean;
  paused: boolean;
  pickupEnabled: boolean;
  deliveryEnabled: boolean;
  payAtHandoverEnabled: boolean;
  pickupPrepMinutes: number;
  pickupSlotMinutes: number;
  pickupDaysAhead: number;
  deliveryPrepMinutes: number;
  minOrderYen: number;
  storeLocation: { latitude: number; longitude: number } | null;
  checkoutNote: { ja: string | null; en: string | null };
}

export interface OnlineSettingsResponse {
  version: number;
  settings: OnlineSettingsDto;
  hours: HoursWindowDto[];
  tiers: FeeTierDto[];
  link: { token: string; issuedAt: string };
  features: { pickup: boolean; delivery: boolean };
  geocoderEnabled: boolean;
}

// ---------------------------------------------------------------- staff management (Phase 2C)

/** Roles a restaurant assigns itself. Owner accounts are managed by FORRES (platform console). */
export const MANAGEABLE_STAFF_ROLES = ["manager", "cashier", "waiter", "kitchen"] as const;
export type ManageableStaffRole = (typeof MANAGEABLE_STAFF_ROLES)[number];

export interface StaffBranchDto {
  id: string;
  name: string;
}

export interface StaffMembershipDto {
  locationId: string;
  locationName: string;
  role: StaffRole;
  status: "active" | "disabled";
  disabledAt: string | null;
  disabledReason: string | null;
  createdAt: string;
}

export interface StaffMemberDto {
  userId: string;
  displayName: string;
  email: string;
  isSelf: boolean;
  /** Owner at one of the caller's branches: shown, but managed by FORRES. */
  isOwner: boolean;
  memberships: StaffMembershipDto[];
}

export interface StaffMembersResponse {
  members: StaffMemberDto[];
  total: number;
  page: number;
  pageSize: number;
}

export type StaffInvitationStatus = "pending" | "expired" | "accepted" | "revoked";

export interface StaffInvitationDto {
  id: string;
  email: string;
  displayName: string | null;
  role: StaffRole;
  locationId: string;
  locationName: string;
  status: StaffInvitationStatus;
  issuedBy: "platform" | "staff";
  expiresAt: string;
  createdAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
}

export interface StaffInvitationsResponse {
  invitations: StaffInvitationDto[];
  total: number;
  page: number;
  pageSize: number;
}

export interface StaffMemberDetailDto extends StaffMemberDto {
  /** Whether this restaurant may issue a reset link (never says where else the person works). */
  passwordReset: "allowed" | "self" | "owner" | "other_workplaces";
  invitations: StaffInvitationDto[];
}

/** Returned once, by the request that created it. */
export interface IssuedStaffInvitationDto {
  invitationId: string;
  email: string;
  role: StaffRole;
  expiresAt: string;
  activationUrl: string | null;
}

/** Login: a person with several active branches chooses one (409 location_selection_required). */
export interface LocationChoiceDto {
  locationId: string;
  locationName: string;
  restaurantName: string;
  role: StaffRole;
}

// ---------------------------------------------------------------- restaurant settings (Phase 3A)

export interface OpeningPeriodDto {
  /** "HH:MM". An end at or before the start means the next day. */
  startTime: string;
  endTime: string;
}
export interface WeeklyOpeningPeriodDto extends OpeningPeriodDto {
  /** 0 = Sunday … 6 = Saturday: the day the period starts on. */
  dayOfWeek: number;
}
export interface SpecialDayDto {
  id: string;
  /** Branch-local date "YYYY-MM-DD". */
  date: string;
  closed: boolean;
  periods: OpeningPeriodDto[];
  note: string | null;
  version: number;
}
export interface TaxRateSettingDto {
  id: string;
  code: string;
  kind: "standard" | "reduced" | "custom";
  rateBp: number;
  /** Menu items using this rate (dine-in or takeout). */
  menuItems: number;
  removable: boolean;
}

export interface RestaurantSettingsResponse {
  permissions: { canManage: boolean; canManageRestaurant: boolean };
  restaurant: {
    name: string;
    legalName: string | null;
    contactName: string | null;
    contactEmail: string | null;
    contactPhone: string | null;
    status: string;
    version: number;
  };
  subscription: { planCode: string | null; status: string | null };
  branch: {
    id: string;
    name: string;
    address: string | null;
    phone: string | null;
    timeZone: string;
    version: number;
  };
  preferences: {
    qrOrderingEnabled: boolean;
    qrOrderingEntitled: boolean;
    /** Change fund a business day normally starts with: prefills the opening-cash confirmation (Sales & Close). */
    defaultOpeningFloatYen: number;
    version: number;
  };
  hours: {
    weekly: WeeklyOpeningPeriodDto[];
    version: number;
    specialDays: SpecialDayDto[];
    today: string;
    status: {
      open: boolean;
      today: {
        date: string;
        source: "weekly" | "special";
        closed: boolean;
        periods: OpeningPeriodDto[];
      };
    };
  };
  tax: { pricesIncludeTax: boolean; rounding: string; rates: TaxRateSettingDto[] };
  receipt: {
    header: string | null;
    footer: string | null;
    showRestaurantName: boolean;
    showAddress: boolean;
    showPhone: boolean;
    version: number;
  };
}

// ---------------------------------------------------------------- sales & business-day close (Phase 3B.1)

/**
 * Money is integer yen. All totals come from FROZEN snapshots (payments, receipts, online orders): the report never
 * recalculates tax. "Collected" = completed payments whose time falls in the business day; unpaid work is listed
 * separately under `outstanding` and is never counted as sales.
 */
export interface SalesAmountDto {
  count: number;
  amountYen: number;
}

export interface TaxRateTotalsDto {
  rateBp: number;
  /** Sales at this rate including tax / excluding tax, and the tax, summed from each transaction's frozen breakdown. */
  salesInclTaxYen: number;
  salesExclTaxYen: number;
  taxYen: number;
}

export interface OutstandingTableDto {
  tableSessionId: string;
  tableName: string;
  slipNo: number;
  status: string;
  openedAt: string;
  /** Current bill (unpaid). */
  totalYen: number;
}

export interface OutstandingOnlineOrderDto {
  onlineOrderId: string;
  orderNo: number;
  fulfillmentType: "pickup" | "delivery";
  status: string;
  paymentStatus: string;
  scheduledFor: string;
  totalYen: number;
}

export interface CashEntryDto {
  id: string;
  kind: "opening_float";
  amountYen: number;
  reason: string | null;
  supersedesId: string | null;
  recordedBy: string;
  recordedAt: string;
}

export interface DailySalesReportDto {
  businessDate: string;
  timeZone: string;
  /** "HH:MM": the business day runs from this local time to the same time the next day. */
  cutoff: string;
  window: { start: string; end: string };
  generatedAt: string;
  /** Tax mode of the day's transactions (null = no sales; "mixed" if the setting changed during the day). */
  pricesIncludeTax: boolean | "mixed" | null;
  sales: {
    /** Collected, including tax. */
    grossYen: number;
    taxYen: number;
    /** Collected, excluding tax (gross minus tax). */
    netYen: number;
    transactionCount: number;
    /** Dine-in receipts issued (online payments have no receipt yet). */
    receiptCount: number;
    /** Gross / transactions, rounded down to whole yen (0 when there were none). */
    averageYen: number;
  };
  taxByRate: TaxRateTotalsDto[];
  channels: { dineIn: SalesAmountDto; pickup: SalesAmountDto; delivery: SalesAmountDto };
  paymentMethods: (SalesAmountDto & { method: string })[];
  /** Dine-in lines voided during the day (removed from bills before payment; never part of sales). */
  voids: { lineCount: number; quantity: number; amountYen: number };
  /** Online orders scheduled for the day that were rejected or cancelled (never part of sales). */
  onlineCancellations: SalesAmountDto & {
    /** Paid, then cancelled: cash still to be returned (refunds are a later phase). Included in collected cash. */
    refundRequired: OutstandingOnlineOrderDto[];
  };
  /**
   * Unfinished work that belongs to the day (or earlier): blocks the close until resolved. Online orders include paid
   * ones still waiting for handover/delivery (a later cancellation would change the day); `amountYen` counts only
   * money not collected yet.
   */
  outstanding: {
    tables: OutstandingTableDto[];
    onlineOrders: OutstandingOnlineOrderDto[];
    count: number;
    amountYen: number;
  };
  cash: {
    /** Confirmed opening float (null = not confirmed yet). */
    openingFloatYen: number | null;
    openingFloat: CashEntryDto | null;
    /** Cash payments collected (amount due; change given back is already netted out). */
    cashSalesYen: number;
    /** Opening float + cash sales (+ future cash in/out entries). */
    expectedYen: number;
  };
  /** Snapshot consistency (each payment equals its frozen breakdown). Non-zero blocks the close. */
  integrityIssues: number;
}

export interface BusinessDayCloseDto {
  id: string;
  closeNo: number;
  closedAt: string;
  closedBy: string;
  openingFloatYen: number;
  expectedCashYen: number;
  countedCashYen: number;
  /** Counted minus expected: positive = more cash than expected (過剰), negative = short (不足). */
  discrepancyYen: number;
  discrepancyReason: string | null;
  grossSalesYen: number;
  reopened: { at: string; by: string; reason: string } | null;
}

export interface DailySalesViewDto {
  businessDate: string;
  /** The branch's current business date. */
  today: string;
  status: "open" | "closed";
  /** Live figures for an open day; the immutable snapshot of the latest close for a closed day. */
  report: DailySalesReportDto;
  defaultOpeningFloatYen: number;
  /** Every opening-cash entry of the day, oldest first (corrections included). */
  cashEntries: CashEntryDto[];
  /** Every close of the day, oldest first (a reopened close keeps its record). */
  closes: BusinessDayCloseDto[];
  recentDays: { businessDate: string; status: "open" | "closed"; closeCount: number }[];
  permissions: { canClose: boolean; canReopen: boolean };
}

// ---------------------------------------------------------------- receipt printers

/**
 * How a printer model is reached (the restaurant picks maker → connection → model, as in AirREGI):
 * Cloud (LAN / Wi-Fi: the printer itself polls our server over HTTPS, works from any device):
 * - `epson_sdp`: Epson "Server Direct Print".
 * - `star_cloudprnt`: Star "CloudPRNT".
 * On the device (the tablet/phone running the POS hands the receipt to the maker's free print app, which prints on a
 * printer paired by Bluetooth, or reached over LAN/USB, from that device):
 * - `star_passprnt`: Star PassPRNT app (iPad / Android).
 * - `epson_tmassistant`: Epson TM Print Assistant app (iPad / Android).
 * - `sii_agent`: SII URL Print Agent app (iPad / Android), Seiko printers.
 * - `rawbt`: RawBT app (Android only), any ESC/POS Bluetooth printer.
 * - `escpos_serial`: ESC/POS over Web Serial (Chrome / Edge on a Windows, macOS or Linux PC): USB printers set to a
 *   virtual COM port, RS-232 printers, Bluetooth SPP printers paired as a COM port.
 * - `browser`: the device's own print dialog / driver.
 */
export type PrinterConnection =
  | "epson_sdp"
  | "star_cloudprnt"
  | "star_passprnt"
  | "epson_tmassistant"
  | "sii_agent"
  | "rawbt"
  | "escpos_serial"
  | "browser";
export type PrinterBrand = "epson" | "star" | "seiko" | "citizen" | "bixolon" | "other";

/** Cloud connections: the printer polls our server, gets a secret URL and print jobs. */
export function isCloudConnection(c: PrinterConnection | undefined): boolean {
  return c === "epson_sdp" || c === "star_cloudprnt";
}

export interface PrinterModel {
  code: string;
  brand: PrinterBrand;
  name: string;
  connection: PrinterConnection;
  /** Paper widths the model takes (mm). Empty = any width (58, 80 or custom). */
  paperMm: readonly number[];
}

/** Supported printer models. Restaurants choose theirs in Settings → Printers; settings follow the model. */
export const PRINTER_MODELS: readonly PrinterModel[] = [
  {
    code: "epson_tm_m30iii",
    brand: "epson",
    name: "TM-m30III",
    connection: "epson_sdp",
    paperMm: [80, 58],
  },
  {
    code: "epson_tm_m30ii",
    brand: "epson",
    name: "TM-m30II",
    connection: "epson_sdp",
    paperMm: [80, 58],
  },
  {
    code: "epson_tm_m50ii",
    brand: "epson",
    name: "TM-m50II",
    connection: "epson_sdp",
    paperMm: [80, 58],
  },
  {
    code: "epson_tm_m50",
    brand: "epson",
    name: "TM-m50",
    connection: "epson_sdp",
    paperMm: [80, 58],
  },
  {
    code: "epson_tm_t88vii",
    brand: "epson",
    name: "TM-T88VII",
    connection: "epson_sdp",
    paperMm: [80, 58],
  },
  {
    code: "epson_tm_t88vi",
    brand: "epson",
    name: "TM-T88VI",
    connection: "epson_sdp",
    paperMm: [80, 58],
  },
  {
    code: "star_mc_print3",
    brand: "star",
    name: "mC-Print3",
    connection: "star_cloudprnt",
    paperMm: [80, 58],
  },
  {
    code: "star_mc_print2",
    brand: "star",
    name: "mC-Print2",
    connection: "star_cloudprnt",
    paperMm: [58],
  },
  {
    code: "star_tsp100iv",
    brand: "star",
    name: "TSP100IV (TSP143IV)",
    connection: "star_cloudprnt",
    paperMm: [80, 58],
  },
  {
    code: "star_tsp650ii",
    brand: "star",
    name: "TSP650II (CloudPRNT interface)",
    connection: "star_cloudprnt",
    paperMm: [80],
  },
  // Bluetooth (or LAN/USB) from the tablet, through the maker's print app.
  ...(
    [
      ["epson_tm_m30iii_app", "TM-m30III", [80, 58]],
      ["epson_tm_m30ii_app", "TM-m30II", [80, 58]],
      ["epson_tm_m50ii_app", "TM-m50II", [80, 58]],
      ["epson_tm_t88vii_app", "TM-T88VII", [80, 58]],
      ["epson_tm_t20iii_app", "TM-T20III", [80, 58]],
      ["epson_tm_p20ii_app", "TM-P20II", [58]],
      ["epson_tm_p80ii_app", "TM-P80II", [80]],
    ] as const
  ).map(([code, name, paperMm]): PrinterModel => ({
    code,
    brand: "epson",
    name,
    connection: "epson_tmassistant",
    paperMm,
  })),
  ...(
    [
      ["star_mc_print3_app", "mC-Print3", [80, 58]],
      ["star_mc_print2_app", "mC-Print2", [58]],
      ["star_tsp100iv_app", "TSP100IV", [80, 58]],
      ["star_sm_s230i_app", "SM-S230i", [58]],
      ["star_sm_l200_app", "SM-L200", [58]],
      ["star_sm_l300_app", "SM-L300", [80, 58]],
    ] as const
  ).map(([code, name, paperMm]): PrinterModel => ({
    code,
    brand: "star",
    name,
    connection: "star_passprnt",
    paperMm,
  })),
  ...(
    [
      ["sii_rp_f10", "RP-F10", [80, 58]],
      ["sii_rp_e10", "RP-E10 / RP-E11", [80, 58]],
      ["sii_mp_b20", "MP-B20", [58]],
      ["sii_mp_b30", "MP-B30", [80, 58]],
    ] as const
  ).map(([code, name, paperMm]): PrinterModel => ({
    code,
    brand: "seiko",
    name,
    connection: "sii_agent",
    paperMm,
  })),
  // Citizen and Bixolon: ESC/POS-compatible printers, from an Android tablet (RawBT) or a PC browser (Web Serial).
  ...(
    [
      ["citizen_ct_s310ii", "CT-S310II", [80, 58]],
      ["citizen_ct_e351", "CT-E351", [80, 58]],
      ["citizen_ct_s4500", "CT-S4500", [80]],
      ["citizen_cmp_30ii", "CMP-30II", [58]],
    ] as const
  ).flatMap(([code, name, paperMm]): PrinterModel[] => [
    { code: `${code}_rawbt`, brand: "citizen", name, connection: "rawbt", paperMm },
    { code: `${code}_serial`, brand: "citizen", name, connection: "escpos_serial", paperMm },
  ]),
  ...(
    [
      ["bixolon_srp_350iii", "SRP-350III", [80]],
      ["bixolon_srp_330ii", "SRP-330II", [80]],
      ["bixolon_srp_q300", "SRP-Q300", [80]],
      ["bixolon_spp_r200iii", "SPP-R200III", [58]],
    ] as const
  ).flatMap(([code, name, paperMm]): PrinterModel[] => [
    { code: `${code}_rawbt`, brand: "bixolon", name, connection: "rawbt", paperMm },
    { code: `${code}_serial`, brand: "bixolon", name, connection: "escpos_serial", paperMm },
  ]),
  // Epson TM printers on a PC, USB set to a virtual COM port (Epson TM Virtual Port Driver) or RS-232.
  ...(
    [
      ["epson_tm_t20iii_serial", "TM-T20III", [80, 58]],
      ["epson_tm_m30iii_serial", "TM-m30III", [80, 58]],
      ["epson_tm_t88vii_serial", "TM-T88VII", [80, 58]],
    ] as const
  ).map(([code, name, paperMm]): PrinterModel => ({
    code,
    brand: "epson",
    name,
    connection: "escpos_serial",
    paperMm,
  })),
  {
    code: "other_escpos_serial",
    brand: "other",
    name: "ESC/POS receipt printer (PC, USB / serial)",
    connection: "escpos_serial",
    paperMm: [80, 58],
  },
  {
    code: "other_rawbt",
    brand: "other",
    name: "Bluetooth receipt printer (Android, RawBT)",
    connection: "rawbt",
    paperMm: [80, 58],
  },
  {
    code: "other_browser",
    brand: "other",
    name: "Other printer (print dialog)",
    connection: "browser",
    paperMm: [],
  },
];

export interface PrinterDto {
  id: string;
  name: string;
  model: string;
  paperMm: number;
  isDefault: boolean;
  /** Last time the printer contacted the server (cloud models only). */
  lastSeenAt: string | null;
  /** Cloud models: contacted the server within the last minute. */
  online: boolean;
  version: number;
  /** Secret path segment of the URL the printer polls (managers only; null for others and browser models). */
  deviceToken: string | null;
}
export interface PrintersResponse {
  printers: PrinterDto[];
}
export interface PrinterInputDto {
  name: string;
  model: string;
  paperMm: number;
  isDefault?: boolean;
}
/**
 * `unknown`: handed to the printer but never confirmed (the printer went silent). Never re-sent automatically when it
 * could open a cash drawer; a receipt can be printed again from the receipt screen.
 */
export type PrintJobStatus = "queued" | "sent" | "printed" | "failed" | "unknown";
export interface PrintJobDto {
  id: string;
  status: PrintJobStatus;
  error: string | null;
}
/** A rendered receipt: 1-bit raster rows (MSB first, 1 = black), zlib-deflated, base64. */
export interface PrintJobInputDto {
  kind: "receipt" | "test";
  receiptId?: string | null;
  /** The receipt print record (POST /receipts/:id/prints) this job prints; required with `receiptId`. */
  receiptPrintId?: string | null;
  widthDots: number;
  heightDots: number;
  rasterDeflateBase64: string;
}

// ---------------------------------------------------------------- POS hardware (terminals, cash drawer, receipt prints)

/**
 * The life of one hardware operation (a cash drawer opening or a receipt print). Only `confirmed` means the device
 * itself reported success, and even then it means "the printer executed the drawer command", never "the drawer is
 * open": no supported printer reports that reliably.
 * - queued: recorded, not yet handed to anything.
 * - processing: this device is handing it to the printer or the maker's app.
 * - sent: handed over (the printer collected it, the app was opened, the bytes were written); no result yet.
 * - confirmed / failed: the printer or the maker's app reported the result.
 * - unknown: handed over but no result ever came back. Never retried automatically for a drawer.
 */
export type HardwareOpState = "queued" | "processing" | "sent" | "confirmed" | "failed" | "unknown";

/** How the terminal reaches its printer (decides what can be confirmed and whether a tap is needed). */
export type HardwareChannel = "cloud" | "device_app" | "serial" | "dialog";

export type DrawerPin = "pin2" | "pin5";
/** `printer`: the drawer is plugged into the receipt printer's drawer-kick (DK) port. */
export type DrawerConnection = "none" | "printer";
export type DrawerReason = "sale" | "manual" | "refund" | "test" | "recovery";

export function channelOf(connection: PrinterConnection | undefined): HardwareChannel {
  if (connection === "epson_sdp" || connection === "star_cloudprnt") return "cloud";
  if (connection === "escpos_serial") return "serial";
  if (connection === undefined || connection === "browser") return "dialog";
  return "device_app";
}

/**
 * What a connection can do with a drawer on the printer's DK port, from the maker's documentation:
 * - Epson ePOS-Print XML `<pulse drawer="drawer_1|drawer_2">` (Server Direct Print, TM Print Assistant).
 * - Star CloudPRNT `X-Star-CashDrawer: start` on the job; PassPRNT `drawer=ahead` (also without printing).
 * - SII URL Print Agent `Drawer=yes` (only together with printing a PDF).
 * - ESC/POS `ESC p m t1 t2` (RawBT, Web Serial).
 * `drawerOnly`: the drawer can be opened without printing anything. `pins`: selectable DK pins.
 */
export interface ConnectionCapabilities {
  drawer: boolean;
  drawerOnly: boolean;
  pins: readonly DrawerPin[];
  /** The printer reports each job's result back (only then can anything be `confirmed`). */
  confirmsResult: boolean;
  /** Prints and opens the drawer without anyone tapping (a maker's app can only be opened from a tap). */
  unattended: boolean;
}

/**
 * Models for which no drawer can be set up, whatever their connection could carry. A model is listed when the
 * official sources read for this work do NOT document a cash drawer kick-out (DK) connector or drawer control for it
 * (docs/hardware/02 lists the sources). This is "not documented, so blocked", never "proven absent": nothing here is
 * inferred from a form factor. A model leaves this set only when its manual documents a DK connector AND a physical
 * test (docs/hardware/06) passes.
 *
 * Not listed: the Star TSP650II. Star's CloudPRNT protocol guide lists `X-Star-CashDrawer` for the IFBD-HI01X/HI02X
 * interface from firmware 1.1.0, the interface the TSP650II uses for CloudPRNT (docs/hardware/02).
 */
export const MODELS_WITHOUT_DRAWER_PORT: ReadonlySet<string> = new Set([
  "epson_tm_p20ii_app",
  "epson_tm_p80ii_app",
  "star_sm_s230i_app",
  "star_sm_l200_app",
  "star_sm_l300_app",
  "sii_mp_b20",
  "sii_mp_b30",
  "citizen_cmp_30ii_rawbt",
  "citizen_cmp_30ii_serial",
  "bixolon_spp_r200iii_rawbt",
  "bixolon_spp_r200iii_serial",
]);

export function printerCapabilities(modelCode: string | null | undefined): ConnectionCapabilities {
  const model = modelCode ? PRINTER_MODELS.find((m) => m.code === modelCode) : undefined;
  const caps = connectionCapabilities(model ? model.connection : undefined);
  if (model && MODELS_WITHOUT_DRAWER_PORT.has(model.code))
    return { ...caps, drawer: false, drawerOnly: false, pins: [] };
  return caps;
}

export function connectionCapabilities(c: PrinterConnection | undefined): ConnectionCapabilities {
  switch (c) {
    case "epson_sdp":
      return {
        drawer: true,
        drawerOnly: true,
        pins: ["pin2", "pin5"],
        confirmsResult: true,
        unattended: true,
      };
    case "star_cloudprnt":
      return {
        drawer: true,
        drawerOnly: true,
        pins: ["pin2"],
        confirmsResult: true,
        unattended: true,
      };
    case "epson_tmassistant":
      return {
        drawer: true,
        drawerOnly: true,
        pins: ["pin2", "pin5"],
        confirmsResult: true,
        unattended: false,
      };
    case "star_passprnt":
      return {
        drawer: true,
        drawerOnly: true,
        pins: ["pin2"],
        confirmsResult: true,
        unattended: false,
      };
    case "sii_agent":
      return {
        drawer: true,
        drawerOnly: false,
        pins: ["pin2"],
        confirmsResult: true,
        unattended: false,
      };
    case "rawbt":
      return {
        drawer: true,
        drawerOnly: true,
        pins: ["pin2", "pin5"],
        confirmsResult: false,
        unattended: false,
      };
    case "escpos_serial":
      return {
        drawer: true,
        drawerOnly: true,
        pins: ["pin2", "pin5"],
        confirmsResult: false,
        unattended: true,
      };
    case "browser":
    case undefined:
    default:
      return {
        drawer: false,
        drawerOnly: false,
        pins: [],
        confirmsResult: false,
        unattended: false,
      };
  }
}

export interface PosTerminalSettingsDto {
  /** The receipt printer this terminal prints on (one of the branch's printers), or null: the branch default. */
  receiptPrinterId: string | null;
  autoPrint: boolean;
  autoDrawer: boolean;
  drawerConnection: DrawerConnection;
  drawerPin: DrawerPin;
  /** Authorized staff may open the drawer for a refund from this terminal. */
  refundDrawer: boolean;
}

export interface PosTerminalDto extends PosTerminalSettingsDto {
  id: string;
  name: string;
  version: number;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface PosTerminalsResponse {
  terminals: PosTerminalDto[];
}

/** Created or re-paired: the secret is shown once and kept only on this device. */
export interface PosTerminalCredentialDto {
  id: string;
  secret: string;
}

export interface DrawerOperationDto {
  id: string;
  terminalId: string;
  printerId: string | null;
  reason: DrawerReason;
  paymentId: string | null;
  channel: HardwareChannel;
  state: HardwareOpState;
  pin: DrawerPin;
  error: string | null;
  createdAt: string;
  requestedBy: string | null;
}

/** This device as a terminal: its settings, its printer and its recent drawer operations (diagnostics). */
export interface CurrentTerminalResponse {
  terminal: PosTerminalDto;
  printer: PrinterDto | null;
  recentDrawerOperations: DrawerOperationDto[];
  permissions: { canOpenDrawer: boolean; canManage: boolean };
}

/**
 * Hardware plan returned with a payment. `drawer` is the sale's single drawer operation (created at most once per
 * payment, whatever the retries); `drawerSkipped` says why there is none.
 */
export interface PaymentHardwareDto {
  terminalId: string;
  drawer: DrawerOperationDto | null;
  drawerSkipped:
    | null
    | "no_cash"
    | "auto_off"
    | "no_drawer"
    | "no_printer"
    | "unsupported"
    /** The payment is older than the sale-drawer window (a late replay): a drawer never opens long after a sale. */
    | "stale"
    /** The hardware step itself failed (the payment stands): staff open the drawer by hand if needed. */
    | "error";
  autoPrint: boolean;
}

export type ReceiptPrintKind = "original" | "reprint";

export interface ReceiptPrintDto {
  id: string;
  receiptId: string;
  kind: ReceiptPrintKind;
  /** 0 for the original; 1, 2, … for each reprint. */
  copyNo: number;
  channel: HardwareChannel;
  state: HardwareOpState;
  auto: boolean;
  printerId: string | null;
  error: string | null;
  createdAt: string;
}

export interface ReceiptPrintInputDto {
  channel: HardwareChannel;
  printerId?: string | null;
  /** The automatic print right after payment (at most one per receipt). */
  auto?: boolean;
}

export interface ReceiptHistoryItemDto {
  id: string;
  receiptNo: number;
  issuedAt: string;
  tableName: string;
  totalYen: number;
  paymentMethod: "cash";
  printCount: number;
  lastPrintState: HardwareOpState | null;
}

export interface ReceiptHistoryResponse {
  receipts: ReceiptHistoryItemDto[];
  nextCursor: string | null;
}

/** What a device reports after handing an operation to a maker's app or a serial port. */
export interface HardwareReportDto {
  state: "sent" | "confirmed" | "failed" | "unknown";
  error?: string | null;
}
