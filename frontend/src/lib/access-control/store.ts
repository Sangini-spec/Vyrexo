import { JsonAccessControlStore } from "./json-adapter";
import { SupabaseAccessControlStore } from "./supabase-adapter";
import type {
  AccessRequestRecord,
  AccessRequestStatus,
  AdminSessionRecord,
  AdminTotpRecord,
  ApiUsageLogRecord,
  AppUserRecord,
  AuditLogRecord,
  BuildAccessStatus,
  FeatureFlagRecord,
  FeatureFlagStatus,
  UserRole,
} from "./types";

export interface UpsertUserInput {
  id: string;
  email: string;
  displayName?: string;
  isGuest?: boolean;
  defaultBuildAccessStatus?: BuildAccessStatus;
  defaultRole?: UserRole;
}

export interface CreateAccessRequestInput {
  userId: string;
  email: string;
  displayName: string;
  isGuest: boolean;
  reason: string;
  requestedExpiry?: string | null;
}

export interface CreateFeatureFlagInput {
  key: string;
  name: string;
  description: string;
  beforePreviewUrl?: string | null;
  afterPreviewUrl?: string | null;
  beforeSummary?: string;
  afterSummary?: string;
  beforeSnapshotJson?: Record<string, unknown> | null;
  afterSnapshotJson?: Record<string, unknown> | null;
  actorEmail: string;
}

export interface UpdateFeatureFlagInput {
  id: string;
  name?: string;
  description?: string;
  beforePreviewUrl?: string | null;
  afterPreviewUrl?: string | null;
  beforeSummary?: string;
  afterSummary?: string;
  beforeSnapshotJson?: Record<string, unknown> | null;
  afterSnapshotJson?: Record<string, unknown> | null;
  actorEmail: string;
}

export interface AccessControlStore {
  readonly backend: "supabase" | "json";

  // Users
  getUserById(id: string): Promise<AppUserRecord | null>;
  getUserByEmail(email: string): Promise<AppUserRecord | null>;
  upsertUser(input: UpsertUserInput): Promise<AppUserRecord>;
  listUsers(): Promise<AppUserRecord[]>;
  updateUserBuildAccess(params: {
    userId: string;
    buildAccessStatus: BuildAccessStatus;
    approvedBy: string;
    expiresAt?: string | null;
    apiQuotaLimit?: number | null;
    resetQuotaUsed?: boolean;
  }): Promise<AppUserRecord>;
  incrementUserQuotaUsed(userId: string, amount?: number): Promise<AppUserRecord | null>;
  ensureSoleAdmin(email: string, id?: string): Promise<AppUserRecord>;

  // Access requests
  createAccessRequest(input: CreateAccessRequestInput): Promise<AccessRequestRecord>;
  getAccessRequestById(id: string): Promise<AccessRequestRecord | null>;
  getLatestAccessRequestForUser(userId: string): Promise<AccessRequestRecord | null>;
  listAccessRequests(status?: AccessRequestStatus | "ALL"): Promise<AccessRequestRecord[]>;
  countPendingAccessRequests(): Promise<number>;
  updateAccessRequestDecision(params: {
    id: string;
    status: AccessRequestStatus;
    adminComment?: string | null;
    reviewedBy: string;
  }): Promise<AccessRequestRecord | null>;

  // Feature flags
  listFeatureFlags(includeNonLive: boolean): Promise<FeatureFlagRecord[]>;
  getFeatureFlagById(id: string): Promise<FeatureFlagRecord | null>;
  createFeatureFlag(input: CreateFeatureFlagInput): Promise<FeatureFlagRecord>;
  updateFeatureFlag(input: UpdateFeatureFlagInput): Promise<FeatureFlagRecord | null>;
  decideFeatureFlag(params: {
    id: string;
    status: FeatureFlagStatus;
    adminComment?: string | null;
    actorEmail: string;
    isRollback?: boolean;
  }): Promise<FeatureFlagRecord | null>;

  // Admin TOTP
  getAdminTotp(userId: string): Promise<AdminTotpRecord | null>;
  saveAdminTotp(record: AdminTotpRecord): Promise<AdminTotpRecord>;

  // Admin sessions
  createAdminSession(record: AdminSessionRecord): Promise<AdminSessionRecord>;
  getAdminSession(idHash: string): Promise<AdminSessionRecord | null>;
  touchAdminSession(idHash: string, lastActiveAt: string, idleExpiresAt: string): Promise<void>;
  revokeAdminSession(idHash: string): Promise<void>;
  revokeAllAdminSessions(userId: string): Promise<number>;
  listActiveAdminSessions(userId: string): Promise<AdminSessionRecord[]>;

  // Logs
  appendAuditLog(entry: Omit<AuditLogRecord, "id" | "createdAt">): Promise<AuditLogRecord>;
  listAuditLogs(limit?: number, actionFilter?: string): Promise<AuditLogRecord[]>;
  appendApiUsageLog(entry: Omit<ApiUsageLogRecord, "id" | "createdAt">): Promise<ApiUsageLogRecord>;
  listApiUsageLogs(limit?: number, tierFilter?: string): Promise<ApiUsageLogRecord[]>;
}

const globalStore = globalThis as unknown as {
  __vyrexoAccessStore?: AccessControlStore;
  __vyrexoAccessStoreKey?: string;
};

export function isSupabaseAdminConfigured(): boolean {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  return Boolean(
    url &&
      serviceKey &&
      !url.includes("your-project.supabase.co") &&
      !url.includes("placeholder.supabase.co")
  );
}

export function getAccessControlStore(): AccessControlStore {
  const wantSupabase = isSupabaseAdminConfigured();
  const key = wantSupabase ? "supabase" : "json";
  if (globalStore.__vyrexoAccessStore && globalStore.__vyrexoAccessStoreKey === key) {
    return globalStore.__vyrexoAccessStore;
  }

  globalStore.__vyrexoAccessStore = wantSupabase
    ? new SupabaseAccessControlStore()
    : new JsonAccessControlStore();
  globalStore.__vyrexoAccessStoreKey = key;
  return globalStore.__vyrexoAccessStore;
}
