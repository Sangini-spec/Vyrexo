/**
 * Shared types and single-admin invariant for Vyrexo's
 * Admin Test Portal, Visual Feature Flags, and Build Access Enforcement.
 */

export const SOLE_ADMIN_EMAIL = "sanginitripathi8@gmail.com" as const;

export const ADMIN_SESSION_TIMEOUT_MS = 30 * 60 * 1000; // 30 minutes
export const ADMIN_SESSION_COOKIE_NAME = "vyrexo_admin_2fa_session";
export const GUEST_TOKEN_COOKIE_NAME = "vyrexo_guest_token";
export const LOCAL_SESSION_COOKIE_NAME = "vyrexo_local_session";

export type UserRole = "user" | "admin";

export type BuildAccessStatus = "NONE" | "PENDING" | "APPROVED" | "REJECTED" | "REVOKED";

export type AccessRequestStatus = "PENDING" | "APPROVED" | "REJECTED" | "REVOKED";

export type FeatureFlagStatus = "IN_TESTING" | "APPROVED" | "LIVE" | "REJECTED";

export type ApiTier = "chat" | "build" | "admin";

export function normalizeEmail(email?: string | null): string {
  return (email || "").trim().toLowerCase();
}

export function isSoleAdminEmail(email?: string | null): boolean {
  return normalizeEmail(email) === SOLE_ADMIN_EMAIL;
}

export interface AppUserRecord {
  id: string;
  email: string;
  displayName: string;
  role: UserRole;
  buildAccessStatus: BuildAccessStatus;
  approvedAt: string | null;
  approvedBy: string | null;
  expiresAt: string | null;
  apiQuotaLimit: number | null; // null = unlimited
  apiQuotaUsed: number;
  isGuest: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AccessRequestRecord {
  id: string;
  userId: string;
  email: string;
  displayName: string;
  isGuest: boolean;
  reason: string;
  status: AccessRequestStatus;
  adminComment: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  requestedExpiry: string | null;
  createdAt: string;
  updatedAt: string;
  // Enriched view fields from app_users (returned by admin listing)
  quotaLimit?: number | null;
  quotaUsed?: number;
  expiresAt?: string | null;
  buildAccessStatus?: BuildAccessStatus;
}

export interface FeatureFlagRecord {
  id: string;
  key: string;
  name: string;
  description: string;
  status: FeatureFlagStatus;
  version: number;
  previousStatus: FeatureFlagStatus | null;
  beforePreviewUrl: string | null;
  afterPreviewUrl: string | null;
  beforeSummary: string;
  afterSummary: string;
  beforeSnapshotJson: Record<string, unknown> | null;
  afterSnapshotJson: Record<string, unknown> | null;
  adminComment: string | null;
  createdBy: string;
  updatedBy: string;
  approvedAt: string | null;
  rolledBackAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminTotpRecord {
  userId: string;
  secretEncrypted: string;
  isEnabled: boolean;
  recoveryCodeHashes: string[];
  lastUsedStep: number;
  enrolledAt: string | null;
  updatedAt: string;
}

export interface AdminSessionRecord {
  id: string; // SHA-256 hash of opaque token
  userId: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  idleExpiresAt: string;
  revokedAt: string | null;
  ipPrefix: string | null;
  userAgent: string | null;
}

export interface AuditLogRecord {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  comment: string | null;
  ipPrefix: string | null;
  createdAt: string;
}

export interface ApiUsageLogRecord {
  id: string;
  userId: string | null;
  email: string | null;
  route: string;
  method: string;
  tier: ApiTier;
  provider: string | null;
  statusCode: number;
  allowed: boolean;
  blockReason: string | null;
  quotaCost: number;
  durationMs: number;
  createdAt: string;
}

export interface AccessStateSnapshot {
  authenticated: boolean;
  isGuest: boolean;
  userId: string | null;
  email: string | null;
  displayName: string;
  role: UserRole;
  isAdmin: boolean;
  buildAccessStatus: BuildAccessStatus;
  canBuild: boolean;
  isExpired: boolean;
  quotaExhausted: boolean;
  expiresAt: string | null;
  apiQuotaLimit: number | null;
  apiQuotaUsed: number;
  adminComment: string | null;
  pendingRequest: AccessRequestRecord | null;
  latestRequest: AccessRequestRecord | null;
  storageBackend: "supabase" | "json";
}

export interface BuildAccessErrorPayload {
  ok: false;
  code: "BUILD_ACCESS_REQUIRED" | "BUILD_QUOTA_EXCEEDED" | "RATE_LIMITED";
  error: string;
  status: BuildAccessStatus;
  isExpired?: boolean;
  quotaExhausted?: boolean;
  expiresAt?: string | null;
  apiQuotaLimit?: number | null;
  apiQuotaUsed?: number;
  adminComment?: string | null;
  retryAfterSec?: number;
}
