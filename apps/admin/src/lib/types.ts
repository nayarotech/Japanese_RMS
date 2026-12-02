/** Shapes returned by /api/v1/platform (see apps/api/src/modules/platform-admin). */
export interface AuditEvent {
  id: string;
  createdAt: string;
  actorType: "operator" | "cli" | "restaurant_user" | "system";
  actorLabel: string | null;
  operator: { id: string; email: string | null; displayName: string | null } | null;
  action: string;
  outcome: "success" | "denied" | "failure";
  target: { type: string; id: string | null } | null;
  tenant: { id: string; name: string | null } | null;
  locationId: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  reason: string | null;
  requestId: string | null;
}
export interface AuditPage {
  events: AuditEvent[];
  page: number;
  pageSize: number;
  hasMore: boolean;
}
export interface Dashboard {
  restaurants: { total: number; active: number; suspended: number; closed: number };
  branches: {
    total: number;
    byPlan: Record<string, number>;
    otherPlans: number;
    withoutSubscription: number;
    trial: number;
    subscriptionSuspended: number;
    endingWithin30Days: number;
    endedNotRenewed: number;
  };
  invitations: { pending: number; expired: number };
  recentActivity: AuditEvent[];
  generatedAt: string;
}
export interface RestaurantRow {
  id: string;
  name: string;
  legalName: string | null;
  status: "active" | "suspended" | "closed";
  createdAt: string;
  branches: { id: string; name: string; plan: string | null; subscriptionStatus: string | null }[];
  owners: { active: number; disabled: number };
  pendingInvitations: number;
}
export interface RestaurantPage {
  restaurants: RestaurantRow[];
  total: number;
  page: number;
  pageSize: number;
}
export interface Subscription {
  id: string;
  planCode: string;
  status: string;
  startsAt: string;
  endsAt: string | null;
  createdAt: string;
  note: string | null;
  suspendedAt: string | null;
  suspendedReason: string | null;
}
export interface Branch {
  id: string;
  name: string;
  timeZone: string;
  address: string | null;
  phone: string | null;
  createdAt: string;
  effectiveFeatures: string[];
  currentPlan: string | null;
  subscriptionStatus: string | null;
  subscriptions: Subscription[];
}
export interface Owner {
  userId: string;
  locationId: string;
  email: string;
  displayName: string;
  userStatus: string;
  accessStatus: "active" | "disabled";
  disabledReason: string | null;
}
export interface Invitation {
  id: string;
  locationId: string;
  email: string;
  role: string;
  status: "pending" | "expired" | "accepted" | "revoked";
  expiresAt: string;
  createdAt: string;
}
export interface RestaurantDetail {
  id: string;
  name: string;
  legalName: string | null;
  contact: { name: string | null; email: string | null; phone: string | null };
  notes: string | null;
  status: "active" | "suspended" | "closed";
  suspendedAt: string | null;
  suspendedReason: string | null;
  createdAt: string;
  version: number;
  branches: Branch[];
  owners: Owner[];
  invitations: Invitation[];
}
export interface IssuedInvitation {
  invitationId: string;
  email: string;
  role: string;
  expiresAt: string;
  activationUrl: string | null;
}
export interface Plan {
  code: string;
  name: string;
  version: number;
  features: string[];
}
export interface Brand {
  id: string;
  displayName: string;
  shortMark: string;
}
