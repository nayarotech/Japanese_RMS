/**
 * Kysely table types. Hand-maintained to mirror migrations/*.ts.
 * Each module may only query the tables it owns (see modules/README.md).
 */
import type { ColumnType, Generated, Insertable, Selectable, Updateable } from "kysely";

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;
type NullableTimestamp = ColumnType<
  Date | null,
  Date | string | null | undefined,
  Date | string | null
>;
type Json<T> = ColumnType<T, T, T>;

export type StaffRole = "owner" | "manager" | "cashier" | "waiter" | "kitchen";
export type OrderSource = "STAFF_POS" | "TABLE_QR" | "ONLINE_PICKUP" | "ONLINE_DELIVERY";
// Status/value types are owned by the domain layer (dependencies point inward).
import type {
  KitchenItemStatus,
  KitchenTicketStatus,
} from "../../modules/kitchen/domain/status.js";
import type { TaxRounding } from "../../modules/orders/domain/pricing.js";
import type { TableSessionStatus } from "../../modules/tables/domain/session-rules.js";
import type {
  FulfillmentType,
  OnlineOrderStatus,
  OnlinePaymentMethod,
  OnlinePaymentStatus,
} from "../../modules/online-orders/domain/status.js";
export type { KitchenItemStatus, KitchenTicketStatus, TableSessionStatus, TaxRounding };
export type { FulfillmentType, OnlineOrderStatus, OnlinePaymentMethod, OnlinePaymentStatus };
import type { PlatformRole } from "../../modules/platform-admin/domain/permissions.js";
export type { PlatformRole };

export interface BrandsTable {
  id: Generated<string>;
  display_name: string;
  short_mark: string;
  primary_color: string;
  support_email: string | null;
  support_phone: string | null;
  created_at: Generated<Date>;
}
export interface BrandDomainsTable {
  host: string;
  brand_id: string;
}
export interface UsersTable {
  id: Generated<string>;
  email: string;
  password_hash: string;
  display_name: string;
  status: Generated<"active" | "disabled">;
  failed_login_count: Generated<number>;
  locked_until: NullableTimestamp;
  created_at: Generated<Date>;
}
export interface PlansTable {
  id: Generated<string>;
  code: string;
  name: string;
}
export interface PlanVersionsTable {
  id: Generated<string>;
  plan_id: string;
  version: number;
  published_at: Generated<Date>;
}
export interface PlanVersionFeaturesTable {
  plan_version_id: string;
  feature_key: string;
}
export type TenantStatus = "active" | "suspended" | "closed";
export interface TenantsTable {
  id: Generated<string>;
  brand_id: string;
  name: string;
  status: Generated<TenantStatus>;
  created_at: Generated<Date>;
  legal_name: ColumnType<string | null, string | null | undefined, string | null>;
  contact_name: ColumnType<string | null, string | null | undefined, string | null>;
  contact_email: ColumnType<string | null, string | null | undefined, string | null>;
  contact_phone: ColumnType<string | null, string | null | undefined, string | null>;
  notes: ColumnType<string | null, string | null | undefined, string | null>;
  suspended_at: NullableTimestamp;
  suspended_reason: ColumnType<string | null, string | null | undefined, string | null>;
  created_by_operator_id: ColumnType<string | null, string | null | undefined, string | null>;
  updated_at: Generated<Date>;
  version: Generated<number>;
}
export interface LocationsTable {
  id: Generated<string>;
  tenant_id: string;
  name: string;
  time_zone: Generated<string>;
  business_day_cutoff: Generated<string>;
  prices_include_tax: Generated<boolean>;
  tax_rounding: Generated<TaxRounding>;
  qr_ordering_enabled: Generated<boolean>;
  receipt_header: string | null;
  receipt_footer: string | null;
  created_at: Generated<Date>;
  address: ColumnType<string | null, string | null | undefined, string | null>;
  phone: ColumnType<string | null, string | null | undefined, string | null>;
  /** Restaurant settings (2026120401): optimistic-concurrency counters per settings section. */
  version: Generated<number>;
  hours_version: Generated<number>;
  receipt_version: Generated<number>;
  /** What receipts issued FROM NOW ON print in addition to the branch name (issued receipts never change). */
  receipt_show_restaurant_name: Generated<boolean>;
  receipt_show_address: Generated<boolean>;
  receipt_show_phone: Generated<boolean>;
  settings_updated_at: NullableTimestamp;
  settings_updated_by: ColumnType<string | null, string | null | undefined, string | null>;
  /** Business-day close (2026120501): the change fund a business day normally starts with (prefill only). */
  default_opening_float_yen: Generated<number>;
}
/** Weekly opening periods of a branch (2026120401). Not menu availability, not online-ordering hours. */
export interface LocationOperatingHoursTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  day_of_week: number;
  start_time: string;
  end_time: string;
}
export interface LocationSpecialDaysTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  /** Local calendar date "YYYY-MM-DD". Always SELECT it as text (`to_char`): pg would parse DATE into a JS Date. */
  service_date: ColumnType<string, string, string>;
  is_closed: boolean;
  note: ColumnType<string | null, string | null | undefined, string | null>;
  version: Generated<number>;
  created_by: ColumnType<string | null, string | null | undefined, string | null>;
  updated_by: ColumnType<string | null, string | null | undefined, string | null>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface LocationSpecialDayHoursTable {
  id: Generated<string>;
  tenant_id: string;
  special_day_id: string;
  start_time: string;
  end_time: string;
}
export interface TaxRatesTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  code: string;
  rate_bp: number;
  created_at: Generated<Date>;
}
export interface LocationMembershipsTable {
  tenant_id: string;
  location_id: string;
  user_id: string;
  role: StaffRole;
  created_at: Generated<Date>;
  /** Restaurant-scoped access (2026120301): a disabled membership cannot log in or authenticate. */
  status: Generated<"active" | "disabled">;
  disabled_at: NullableTimestamp;
  disabled_reason: ColumnType<string | null, string | null | undefined, string | null>;
}
export interface StaffSessionsTable {
  id: Generated<string>;
  token_hash: Buffer;
  user_id: string;
  tenant_id: string;
  location_id: string;
  created_at: Generated<Date>;
  last_seen_at: Timestamp;
  idle_expires_at: Timestamp;
  absolute_expires_at: Timestamp;
  revoked_at: NullableTimestamp;
  ip: string | null;
  user_agent: string | null;
}
export interface SubscriptionsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  plan_version_id: string;
  status: "trial" | "active" | "past_due" | "suspended" | "cancelled" | "expired";
  starts_at: Timestamp;
  ends_at: NullableTimestamp;
  created_at: Generated<Date>;
  created_by_operator_id: ColumnType<string | null, string | null | undefined, string | null>;
  note: ColumnType<string | null, string | null | undefined, string | null>;
  suspended_at: NullableTimestamp;
  suspended_reason: ColumnType<string | null, string | null | undefined, string | null>;
  status_before_suspension: ColumnType<
    "trial" | "active" | "past_due" | null,
    "trial" | "active" | "past_due" | null | undefined,
    "trial" | "active" | "past_due" | null
  >;
}
export interface LocationCountersTable {
  tenant_id: string;
  location_id: string;
  counter: "slip" | "order" | "receipt";
  value: ColumnType<string, string | number | undefined, string | number>;
}
export interface IdempotencyRecordsTable {
  tenant_id: string;
  scope: string;
  key: string;
  request_hash: string;
  response_status: number | null;
  response_body: Json<unknown> | null;
  created_at: Generated<Date>;
}
export interface AuditEventsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string | null;
  actor_type: "staff" | "guest" | "system";
  actor_id: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  metadata: Json<Record<string, unknown>>;
  request_id: string | null;
  ip: string | null;
  created_at: Generated<Date>;
}
export interface OutboxEventsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string | null;
  event_type: string;
  payload: Json<Record<string, unknown>>;
  created_at: Generated<Date>;
  processed_at: NullableTimestamp;
  attempts: Generated<number>;
  last_error: string | null;
}
export interface RestaurantTablesTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  name: string;
  area: string | null;
  capacity: number;
  is_active: Generated<boolean>;
  sort_order: Generated<number>;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface TableQrTokensTable {
  token: string;
  tenant_id: string;
  location_id: string;
  table_id: string;
  issued_at: Generated<Date>;
  revoked_at: NullableTimestamp;
}
export interface TableSessionsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  table_id: string;
  status: Generated<TableSessionStatus>;
  guest_count: number;
  slip_no: number;
  assigned_waiter_id: string | null;
  opened_by: string | null;
  opened_at: Generated<Date>;
  bill_requested_at: NullableTimestamp;
  closed_at: NullableTimestamp;
  closed_by: string | null;
  version: Generated<number>;
  staff_called_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
}
export interface GuestSessionsTable {
  id: Generated<string>;
  token_hash: Buffer;
  tenant_id: string;
  location_id: string;
  table_session_id: string;
  created_at: Generated<Date>;
  expires_at: Timestamp;
  revoked_at: NullableTimestamp;
  ip: string | null;
}
export interface MenuCategoriesTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  sort_order: Generated<number>;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
  /** Deleted category kept only because deleted dishes (order history) still point at it. */
  deleted_at: NullableTimestamp;
}
export interface MenuCategoryTranslationsTable {
  tenant_id: string;
  category_id: string;
  locale: "ja" | "en";
  name: string;
}
export interface MenuItemsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  category_id: string;
  code: string | null;
  price_yen: number;
  tax_rate_id: string;
  takeout_tax_rate_id: Generated<string | null>;
  is_available: Generated<boolean>;
  is_active: Generated<boolean>;
  sort_order: Generated<number>;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
  tags: ColumnType<string[], string[] | undefined, string[]>;
  allergens: ColumnType<string[], string[] | undefined, string[]>;
  /** False = dine-in only (hidden online, refused on takeout/delivery orders). */
  takeout_available: Generated<boolean>;
  /** Deleted dish kept only for order history; treated as gone everywhere else. */
  deleted_at: NullableTimestamp;
}
/** One chosen option as snapshotted on an order line (names in every language, price delta in yen). */
export interface OrderItemOptionSnapshot {
  groupId: string;
  groupNameJa: string;
  groupNameEn: string | null;
  optionId: string;
  nameJa: string;
  nameEn: string | null;
  priceDeltaYen: number;
}
export interface MenuOptionGroupsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  name_ja: string;
  name_en: string | null;
  min_select: Generated<number>;
  max_select: Generated<number>;
  is_active: Generated<boolean>;
  sort_order: Generated<number>;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface MenuOptionsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  group_id: string;
  name_ja: string;
  name_en: string | null;
  price_delta_yen: Generated<number>;
  is_default: Generated<boolean>;
  is_available: Generated<boolean>;
  sort_order: Generated<number>;
  created_at: Generated<Date>;
}
export interface MenuItemOptionGroupsTable {
  tenant_id: string;
  location_id: string;
  menu_item_id: string;
  group_id: string;
  sort_order: Generated<number>;
}
export interface MenuPlansTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  name_ja: string;
  name_en: string | null;
  description_ja: string | null;
  description_en: string | null;
  price_per_person_yen: number;
  tax_rate_id: string;
  duration_minutes: number;
  last_order_minutes: Generated<number>;
  is_active: Generated<boolean>;
  sort_order: Generated<number>;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface MenuPlanItemsTable {
  tenant_id: string;
  location_id: string;
  plan_id: string;
  menu_item_id: string;
}
export interface TableSessionPlansTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  table_session_id: string;
  plan_id: string;
  name_ja: string;
  name_en: string | null;
  price_per_person_yen: number;
  persons: number;
  tax_rate_bp: number;
  started_at: Date;
  last_order_at: Date;
  ends_at: Date;
  status: Generated<"active" | "finished" | "cancelled">;
  started_by: string;
  cancelled_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  cancelled_by: string | null;
  version: Generated<number>;
  created_at: Generated<Date>;
}
export interface MenuItemTranslationsTable {
  tenant_id: string;
  menu_item_id: string;
  locale: "ja" | "en";
  name: string;
  description: string | null;
}
export type MenuItemImageStatus = "pending" | "active" | "retired" | "deleted";
export interface MenuItemImagesTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  menu_item_id: string;
  status: Generated<MenuItemImageStatus>;
  storage_key: string;
  thumb_storage_key: string;
  content_type: "image/webp";
  width: number;
  height: number;
  byte_size: number;
  thumb_width: number;
  thumb_height: number;
  thumb_byte_size: number;
  source_content_type: "image/jpeg" | "image/png" | "image/webp";
  source_byte_size: number;
  uploaded_by: string | null;
  created_at: Generated<Date>;
  activated_at: NullableTimestamp;
  retired_at: NullableTimestamp;
  deleted_at: NullableTimestamp;
  cleanup_attempts: Generated<number>;
}
export type MenuTypeLabel = "breakfast" | "lunch" | "dinner" | "all_day" | "custom";
export type MenuAvailabilityMode = "operating_hours" | "scheduled";
export interface MenusTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  name_ja: string;
  name_en: string | null;
  description_ja: string | null;
  description_en: string | null;
  menu_type: MenuTypeLabel;
  availability_mode: MenuAvailabilityMode;
  is_active: Generated<boolean>;
  display_order: Generated<number>;
  version: Generated<number>;
  created_by: string | null;
  updated_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface MenuSchedulesTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  menu_id: string;
  day_of_week: number;
  start_time: string;
  end_time: string;
  is_overnight: ColumnType<boolean, never, never>;
  is_active: Generated<boolean>;
  created_at: Generated<Date>;
}
export interface MenuItemAssignmentsTable {
  tenant_id: string;
  location_id: string;
  menu_id: string;
  menu_item_id: string;
  display_order: Generated<number>;
  /** Price on this menu; null = the item's normal price. */
  price_yen: number | null;
  created_at: Generated<Date>;
}
export interface StorefrontProfilesTable {
  location_id: string;
  tenant_id: string;
  display_name: string | null;
  description_ja: string | null;
  description_en: string | null;
  announcement_ja: string | null;
  announcement_en: string | null;
  phone: string | null;
  address_ja: string | null;
  address_en: string | null;
  accent_color: string | null;
  version: Generated<number>;
  updated_by: string | null;
  updated_at: Generated<Date>;
}
export interface StorefrontFeaturedItemsTable {
  tenant_id: string;
  location_id: string;
  menu_item_id: string;
  sort_order: number;
  created_at: Generated<Date>;
}
export type StorefrontImageKind = "logo" | "cover";
export interface StorefrontImagesTable extends Omit<MenuItemImagesTable, "menu_item_id"> {
  kind: StorefrontImageKind;
}
export interface OrdersTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  table_session_id: string | null;
  order_no: number;
  source: OrderSource;
  created_by_user_id: string | null;
  guest_session_id: string | null;
  created_at: Generated<Date>;
}
export interface OrderItemsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  order_id: string;
  table_session_id: string | null;
  menu_item_id: string | null;
  name_ja: string;
  name_en: string | null;
  unit_price_yen: number;
  quantity: number;
  line_total_yen: ColumnType<number, never, never>;
  tax_rate_bp: number;
  base_price_yen: number | null;
  line_kind: Generated<"item" | "plan">;
  session_plan_id: string | null;
  options: ColumnType<OrderItemOptionSnapshot[], OrderItemOptionSnapshot[] | undefined, never>;
  note: string | null;
  status: Generated<"active" | "voided">;
  voided_at: NullableTimestamp;
  voided_by: string | null;
  void_reason: string | null;
  version: Generated<number>;
  created_at: Generated<Date>;
}
export interface KitchenTicketsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  order_id: string;
  table_session_id: string | null;
  table_name: string | null;
  order_no: number;
  due_at: NullableTimestamp;
  source: OrderSource;
  status: Generated<KitchenTicketStatus>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface KitchenTicketItemsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  ticket_id: string;
  order_item_id: string;
  name_ja: string;
  name_en: string | null;
  quantity: number;
  note: string | null;
  options: ColumnType<OrderItemOptionSnapshot[], OrderItemOptionSnapshot[] | undefined, never>;
  status: Generated<KitchenItemStatus>;
  started_at: NullableTimestamp;
  ready_at: NullableTimestamp;
  served_at: NullableTimestamp;
  served_by: string | null;
  picked_up_at: NullableTimestamp;
  picked_up_by: Generated<string | null>;
  version: Generated<number>;
}
export interface PaymentsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  table_session_id: string | null;
  order_id: Generated<string | null>;
  method: "cash";
  status: Generated<"completed">;
  amount_due_yen: number;
  amount_received_yen: number;
  change_yen: number;
  received_by: string;
  created_at: Generated<Date>;
}
export interface ReceiptsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  payment_id: string;
  table_session_id: string;
  receipt_no: number;
  issued_at: Generated<Date>;
  body: Json<Record<string, unknown>>;
}
export interface EntitlementOverridesTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  feature_key: string;
  effect: "grant" | "revoke";
  reason: string;
  granted_by: string;
  starts_at: Timestamp;
  expires_at: NullableTimestamp;
  revoked_at: NullableTimestamp;
  created_at: Generated<Date>;
}
export interface OnlineOrderingSettingsTable {
  location_id: string;
  tenant_id: string;
  is_enabled: Generated<boolean>;
  is_paused: Generated<boolean>;
  pickup_enabled: Generated<boolean>;
  delivery_enabled: Generated<boolean>;
  pay_at_handover_enabled: Generated<boolean>;
  pickup_prep_minutes: Generated<number>;
  pickup_slot_minutes: Generated<number>;
  pickup_days_ahead: Generated<number>;
  delivery_prep_minutes: Generated<number>;
  min_order_yen: Generated<number>;
  store_latitude: number | null;
  store_longitude: number | null;
  checkout_note_ja: string | null;
  checkout_note_en: string | null;
  version: Generated<number>;
  updated_at: Generated<Date>;
  updated_by: string | null;
}
export interface OnlineOrderingHoursTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  weekday: number;
  opens_at: string;
  closes_at: string;
}
export interface DeliveryFeeTiersTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  max_distance_m: number;
  fee_yen: number;
  min_order_yen: Generated<number>;
}
export interface OnlineStoreLinksTable {
  token: string;
  tenant_id: string;
  location_id: string;
  issued_at: Generated<Date>;
  revoked_at: NullableTimestamp;
}
export interface OnlineOrdersTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  order_id: string;
  order_no: number;
  fulfillment_type: FulfillmentType;
  status: Generated<OnlineOrderStatus>;
  payment_method: OnlinePaymentMethod;
  payment_status: Generated<OnlinePaymentStatus>;
  scheduled_for: Timestamp;
  items_subtotal_yen: number;
  delivery_fee_yen: Generated<number>;
  tax_total_yen: number;
  total_yen: number;
  tax_breakdown: Json<{ rateBp: number; baseYen: number; taxYen: number }[]>;
  prices_include_tax: boolean;
  delivery_distance_m: number | null;
  rejection_reason: string | null;
  cancellation_reason: string | null;
  cancelled_by: "staff" | "customer" | null;
  accepted_at: NullableTimestamp;
  ready_at: NullableTimestamp;
  dispatched_at: NullableTimestamp;
  finished_at: NullableTimestamp;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface OnlineOrderContactsTable {
  online_order_id: string;
  tenant_id: string;
  location_id: string;
  name: string;
  phone: string;
  email: string | null;
  postal_code: string | null;
  prefecture: string | null;
  city: string | null;
  address_line1: string | null;
  address_line2: string | null;
  delivery_instructions: string | null;
  latitude: number | null;
  longitude: number | null;
  geocode_precision: string | null;
  created_at: Generated<Date>;
}
export interface OnlineOrderStatusHistoryTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  online_order_id: string;
  from_status: OnlineOrderStatus | null;
  to_status: OnlineOrderStatus;
  actor_type: "staff" | "customer" | "system";
  actor_id: string | null;
  reason: string | null;
  created_at: Generated<Date>;
}
export interface OnlineOrderTrackingTokensTable {
  id: Generated<string>;
  token_hash: Buffer;
  tenant_id: string;
  location_id: string;
  online_order_id: string;
  created_at: Generated<Date>;
  expires_at: Timestamp;
  revoked_at: NullableTimestamp;
}

// ---------------------------------------------------------------- platform administration (2026120201)
type Opt<T> = ColumnType<T | null, T | null | undefined, T | null>;
export interface PlatformOperatorsTable {
  id: Generated<string>;
  email: string;
  display_name: string;
  role: PlatformRole;
  status: Generated<"pending_setup" | "active" | "disabled">;
  password_hash: Opt<string>;
  mfa_secret_enc: Opt<Buffer>;
  mfa_enrolled_at: NullableTimestamp;
  mfa_last_used_step: Opt<string>;
  failed_login_count: Generated<number>;
  locked_until: NullableTimestamp;
  created_by: string;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface PlatformOperatorSetupTokensTable {
  id: Generated<string>;
  token_hash: Buffer;
  operator_id: string;
  purpose: "initial_setup" | "recovery";
  pending_mfa_secret_enc: Opt<Buffer>;
  expires_at: Timestamp;
  used_at: NullableTimestamp;
  revoked_at: NullableTimestamp;
  created_by: string;
  created_at: Generated<Date>;
}
export interface PlatformRecoveryCodesTable {
  id: Generated<string>;
  operator_id: string;
  code_hash: Buffer;
  used_at: NullableTimestamp;
  created_at: Generated<Date>;
}
export interface PlatformSessionsTable {
  id: Generated<string>;
  token_hash: Buffer;
  operator_id: string;
  created_at: Generated<Date>;
  last_seen_at: Generated<Date>;
  idle_expires_at: Timestamp;
  absolute_expires_at: Timestamp;
  mfa_verified_at: NullableTimestamp;
  mfa_failed_attempts: Generated<number>;
  reauth_at: NullableTimestamp;
  revoked_at: NullableTimestamp;
  ip: string | null;
  user_agent: string | null;
}
export interface PlatformAuditEventsTable {
  id: Generated<string>;
  actor_type: "operator" | "cli" | "restaurant_user" | "system";
  operator_id: Opt<string>;
  actor_label: Opt<string>;
  action: string;
  outcome: Generated<"success" | "denied" | "failure">;
  target_type: Opt<string>;
  target_id: Opt<string>;
  tenant_id: Opt<string>;
  location_id: Opt<string>;
  before: Opt<Record<string, unknown>>;
  after: Opt<Record<string, unknown>>;
  reason: Opt<string>;
  request_id: Opt<string>;
  ip: Opt<string>;
  user_agent: Opt<string>;
  created_at: Generated<Date>;
}
export interface PlatformIdempotencyRecordsTable {
  operator_id: string;
  scope: string;
  key: string;
  request_hash: string;
  response_status: number | null;
  response_body: unknown;
  created_at: Generated<Date>;
}
export interface UserInvitationsTable {
  id: Generated<string>;
  token_hash: Buffer;
  tenant_id: string;
  location_id: string;
  email: string;
  role: StaffRole;
  display_name: Opt<string>;
  issued_by_kind: "platform" | "staff";
  issued_by_id: string;
  expires_at: Timestamp;
  accepted_at: NullableTimestamp;
  accepted_user_id: Opt<string>;
  revoked_at: NullableTimestamp;
  created_at: Generated<Date>;
}
export interface PasswordResetTokensTable {
  id: Generated<string>;
  token_hash: Buffer;
  user_id: string;
  tenant_id: Opt<string>;
  issued_by_kind: "platform" | "staff" | "self";
  issued_by_id: Opt<string>;
  expires_at: Timestamp;
  used_at: NullableTimestamp;
  revoked_at: NullableTimestamp;
  created_at: Generated<Date>;
}

// ---------------------------------------------------------------- business-day close (2026120501)
/** PostgreSQL `date`: always read with to_char(...,'YYYY-MM-DD'); written as "YYYY-MM-DD". */
type DateText = ColumnType<string, string, never>;
/** PostgreSQL `bigint`: node-postgres returns a string; convert with Number() (yen totals stay far below 2^53). */
type BigintYen = ColumnType<string, number, never>;
export type BusinessDayStatus = "open" | "closed";
export interface BusinessDaysTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  business_date: DateText;
  status: ColumnType<BusinessDayStatus, BusinessDayStatus | undefined, BusinessDayStatus>;
  close_count: ColumnType<number, number | undefined, number>;
  version: ColumnType<number, number | undefined, number>;
  created_at: Generated<Date>;
  updated_at: ColumnType<Date, Date | undefined, Date>;
}
/** Append-only (UPDATE/DELETE revoked from the runtime role). */
export interface CashMovementsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  business_day_id: string;
  kind: "opening_float";
  amount_yen: number;
  supersedes_id: string | null;
  reason: string | null;
  recorded_by: string;
  recorded_at: Generated<Date>;
}
/** Immutable closing records (UPDATE/DELETE revoked from the runtime role). */
export interface BusinessDayClosesTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  business_day_id: string;
  business_date: DateText;
  close_no: number;
  window_start: Timestamp;
  window_end: Timestamp;
  gross_sales_yen: BigintYen;
  tax_total_yen: BigintYen;
  transaction_count: number;
  opening_float_yen: number;
  cash_sales_yen: BigintYen;
  expected_cash_yen: BigintYen;
  counted_cash_yen: BigintYen;
  discrepancy_yen: BigintYen;
  discrepancy_reason: string | null;
  report: Json<Record<string, unknown>>;
  closed_by: string;
  closed_at: Generated<Date>;
}
/** Immutable reopen records (UPDATE/DELETE revoked from the runtime role). */
export interface BusinessDayReopensTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  business_day_id: string;
  close_id: string;
  reason: string;
  reopened_by: string;
  reopened_at: Generated<Date>;
}

export interface PrintersTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  name: string;
  model: string;
  paper_mm: number;
  is_default: Generated<boolean>;
  last_seen_at: NullableTimestamp;
  last_status: string | null;
  version: Generated<number>;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface PrinterTokensTable {
  token: string;
  tenant_id: string;
  location_id: string;
  printer_id: string;
  issued_at: Generated<Date>;
  revoked_at: NullableTimestamp;
}
export type PrintJobStatus = "queued" | "sent" | "printed" | "failed" | "unknown";
export interface PrintJobsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  printer_id: string;
  kind: "receipt" | "test" | "drawer";
  receipt_id: string | null;
  receipt_print_id: string | null;
  drawer_pin: "pin2" | "pin5" | null;
  status: Generated<PrintJobStatus>;
  width_dots: number | null;
  height_dots: number | null;
  raster: Buffer | null;
  error: string | null;
  created_by: string | null;
  created_at: Generated<Date>;
  sent_at: NullableTimestamp;
  finished_at: NullableTimestamp;
}
export type HardwareOpState = "queued" | "processing" | "sent" | "confirmed" | "failed" | "unknown";
export interface PosTerminalsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  name: string;
  secret_hash: Buffer;
  receipt_printer_id: string | null;
  auto_print: Generated<boolean>;
  auto_drawer: Generated<boolean>;
  drawer_connection: Generated<"none" | "printer">;
  drawer_pin: Generated<"pin2" | "pin5">;
  refund_drawer: Generated<boolean>;
  version: Generated<number>;
  last_seen_at: NullableTimestamp;
  revoked_at: NullableTimestamp;
  created_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface DrawerOperationsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  terminal_id: string;
  printer_id: string | null;
  reason: "sale" | "manual" | "refund" | "test" | "recovery";
  payment_id: string | null;
  recovery_of: string | null;
  channel: "cloud" | "device_app" | "serial";
  pin: "pin2" | "pin5";
  state: Generated<HardwareOpState>;
  print_job_id: string | null;
  note: string | null;
  error: string | null;
  requested_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface ReceiptPrintsTable {
  id: Generated<string>;
  tenant_id: string;
  location_id: string;
  receipt_id: string;
  kind: "original" | "reprint";
  copy_no: number;
  auto: Generated<boolean>;
  channel: "cloud" | "device_app" | "serial" | "dialog";
  terminal_id: string | null;
  printer_id: string | null;
  state: Generated<HardwareOpState>;
  error: string | null;
  requested_by: string | null;
  created_at: Generated<Date>;
  updated_at: Generated<Date>;
}
export interface Database {
  brands: BrandsTable;
  brand_domains: BrandDomainsTable;
  users: UsersTable;
  plans: PlansTable;
  plan_versions: PlanVersionsTable;
  plan_version_features: PlanVersionFeaturesTable;
  tenants: TenantsTable;
  locations: LocationsTable;
  tax_rates: TaxRatesTable;
  location_memberships: LocationMembershipsTable;
  staff_sessions: StaffSessionsTable;
  subscriptions: SubscriptionsTable;
  location_counters: LocationCountersTable;
  idempotency_records: IdempotencyRecordsTable;
  audit_events: AuditEventsTable;
  outbox_events: OutboxEventsTable;
  restaurant_tables: RestaurantTablesTable;
  table_qr_tokens: TableQrTokensTable;
  table_sessions: TableSessionsTable;
  guest_sessions: GuestSessionsTable;
  menu_categories: MenuCategoriesTable;
  menu_category_translations: MenuCategoryTranslationsTable;
  menu_items: MenuItemsTable;
  menu_item_translations: MenuItemTranslationsTable;
  menu_item_images: MenuItemImagesTable;
  menus: MenusTable;
  menu_schedules: MenuSchedulesTable;
  menu_item_assignments: MenuItemAssignmentsTable;
  menu_option_groups: MenuOptionGroupsTable;
  menu_options: MenuOptionsTable;
  menu_item_option_groups: MenuItemOptionGroupsTable;
  printers: PrintersTable;
  printer_tokens: PrinterTokensTable;
  print_jobs: PrintJobsTable;
  pos_terminals: PosTerminalsTable;
  drawer_operations: DrawerOperationsTable;
  receipt_prints: ReceiptPrintsTable;
  menu_plans: MenuPlansTable;
  menu_plan_items: MenuPlanItemsTable;
  table_session_plans: TableSessionPlansTable;
  storefront_profiles: StorefrontProfilesTable;
  storefront_featured_items: StorefrontFeaturedItemsTable;
  storefront_images: StorefrontImagesTable;
  orders: OrdersTable;
  order_items: OrderItemsTable;
  kitchen_tickets: KitchenTicketsTable;
  kitchen_ticket_items: KitchenTicketItemsTable;
  payments: PaymentsTable;
  receipts: ReceiptsTable;
  entitlement_overrides: EntitlementOverridesTable;
  online_ordering_settings: OnlineOrderingSettingsTable;
  online_ordering_hours: OnlineOrderingHoursTable;
  location_operating_hours: LocationOperatingHoursTable;
  location_special_days: LocationSpecialDaysTable;
  location_special_day_hours: LocationSpecialDayHoursTable;
  business_days: BusinessDaysTable;
  cash_movements: CashMovementsTable;
  business_day_closes: BusinessDayClosesTable;
  business_day_reopens: BusinessDayReopensTable;
  delivery_fee_tiers: DeliveryFeeTiersTable;
  online_store_links: OnlineStoreLinksTable;
  online_orders: OnlineOrdersTable;
  online_order_contacts: OnlineOrderContactsTable;
  online_order_status_history: OnlineOrderStatusHistoryTable;
  online_order_tracking_tokens: OnlineOrderTrackingTokensTable;
  platform_operators: PlatformOperatorsTable;
  platform_operator_setup_tokens: PlatformOperatorSetupTokensTable;
  platform_recovery_codes: PlatformRecoveryCodesTable;
  platform_sessions: PlatformSessionsTable;
  platform_audit_events: PlatformAuditEventsTable;
  platform_idempotency_records: PlatformIdempotencyRecordsTable;
  user_invitations: UserInvitationsTable;
  password_reset_tokens: PasswordResetTokensTable;
}

export type NewRow<T extends keyof Database> = Insertable<Database[T]>;
export type Row<T extends keyof Database> = Selectable<Database[T]>;
export type RowUpdate<T extends keyof Database> = Updateable<Database[T]>;
