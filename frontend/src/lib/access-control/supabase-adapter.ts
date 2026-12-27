import crypto from "crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  SOLE_ADMIN_EMAIL,
  isSoleAdminEmail,
  normalizeEmail,
  type AccessRequestRecord,
  type AccessRequestStatus,
  type AdminSessionRecord,
  type AdminTotpRecord,
  type ApiUsageLogRecord,
  type AppUserRecord,
  type AuditLogRecord,
  type BuildAccessStatus,
  type FeatureFlagRecord,
  type FeatureFlagStatus,
} from "./types";
import type {
  AccessControlStore,
  CreateAccessRequestInput,
  CreateFeatureFlagInput,
  UpdateFeatureFlagInput,
  UpsertUserInput,
} from "./store";

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

function mapUser(row: any): AppUserRecord {
  const email = normalizeEmail(row.email);
  return {
    id: row.id,
    email,
    displayName: row.display_name || "",
    role: isSoleAdminEmail(email) ? "admin" : "user",
    buildAccessStatus: row.build_access_status as BuildAccessStatus,
    approvedAt: row.approved_at || null,
    approvedBy: row.approved_by || null,
    expiresAt: row.expires_at || null,
    apiQuotaLimit: row.api_quota_limit ?? null,
    apiQuotaUsed: row.api_quota_used ?? 0,
    isGuest: Boolean(row.is_guest),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapRequest(row: any): AccessRequestRecord {
  return {
    id: row.id,
    userId: row.user_id,
    email: normalizeEmail(row.email),
    displayName: row.display_name || "",
    isGuest: Boolean(row.is_guest),
    reason: row.reason || "",
    status: row.status as AccessRequestStatus,
    adminComment: row.admin_comment || null,
    reviewedBy: row.reviewed_by || null,
    reviewedAt: row.reviewed_at || null,
    requestedExpiry: row.requested_expiry || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapFlag(row: any): FeatureFlagRecord {
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    description: row.description || "",
    status: row.status as FeatureFlagStatus,
    version: row.version ?? 1,
    previousStatus: (row.previous_status as FeatureFlagStatus) || null,
    beforePreviewUrl: row.before_preview_url || null,
    afterPreviewUrl: row.after_preview_url || null,
    beforeSummary: row.before_summary || "",
    afterSummary: row.after_summary || "",
    beforeSnapshotJson: row.before_snapshot_json || null,
    afterSnapshotJson: row.after_snapshot_json || null,
    adminComment: row.admin_comment || null,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    approvedAt: row.approved_at || null,
    rolledBackAt: row.rolled_back_at || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapTotp(row: any): AdminTotpRecord {
  return {
    userId: row.user_id,
    secretEncrypted: row.secret_encrypted,
    isEnabled: Boolean(row.is_enabled),
    recoveryCodeHashes: Array.isArray(row.recovery_code_hashes) ? row.recovery_code_hashes : [],
    lastUsedStep: Number(row.last_used_step || 0),
    enrolledAt: row.enrolled_at || null,
    updatedAt: row.updated_at,
  };
}

function mapSession(row: any): AdminSessionRecord {
  return {
    id: row.id,
    userId: row.user_id,
    createdAt: row.created_at,
    lastActiveAt: row.last_active_at,
    expiresAt: row.expires_at,
    idleExpiresAt: row.idle_expires_at,
    revokedAt: row.revoked_at || null,
    ipPrefix: row.ip_prefix || null,
    userAgent: row.user_agent || null,
  };
}

function mapAudit(row: any): AuditLogRecord {
  return {
    id: row.id,
    actorId: row.actor_id || null,
    actorEmail: row.actor_email || null,
    action: row.action,
    targetType: row.target_type,
    targetId: row.target_id || null,
    beforeState: row.before_state || null,
    afterState: row.after_state || null,
    comment: row.comment || null,
    ipPrefix: row.ip_prefix || null,
    createdAt: row.created_at,
  };
}

function mapUsage(row: any): ApiUsageLogRecord {
  return {
    id: row.id,
    userId: row.user_id || null,
    email: row.email || null,
    route: row.route,
    method: row.method,
    tier: row.tier,
    provider: row.provider || null,
    statusCode: row.status_code,
    allowed: Boolean(row.allowed),
    blockReason: row.block_reason || null,
    quotaCost: row.quota_cost ?? 0,
    durationMs: row.duration_ms ?? 0,
    createdAt: row.created_at,
  };
}

export class SupabaseAccessControlStore implements AccessControlStore {
  readonly backend = "supabase" as const;
  private client: SupabaseClient;

  constructor() {
    const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
    const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
    if (!url || !serviceKey) {
      throw new Error("Supabase URL and SUPABASE_SERVICE_ROLE_KEY are required for SupabaseAccessControlStore");
    }
    this.client = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async getUserById(id: string): Promise<AppUserRecord | null> {
    const { data, error } = await this.client.from("app_users").select("*").eq("id", id).maybeSingle();
    if (error) throw error;
    return data ? mapUser(data) : null;
  }

  async getUserByEmail(email: string): Promise<AppUserRecord | null> {
    const norm = normalizeEmail(email);
    if (!norm) return null;
    const { data, error } = await this.client.from("app_users").select("*").eq("email", norm).maybeSingle();
    if (error) throw error;
    return data ? mapUser(data) : null;
  }

  async upsertUser(input: UpsertUserInput): Promise<AppUserRecord> {
    const norm = normalizeEmail(input.email);
    const existing =
      (await this.getUserByEmail(norm)) || (await this.getUserById(input.id));
    const isAdmin = isSoleAdminEmail(norm);
    const now = new Date().toISOString();

    if (existing) {
      const updates: Record<string, unknown> = {
        role: isAdmin ? "admin" : "user",
        updated_at: now,
      };
      if (input.displayName && !existing.displayName) {
        updates.display_name = input.displayName;
      }
      if (isAdmin && existing.buildAccessStatus !== "APPROVED") {
        updates.build_access_status = "APPROVED";
        updates.approved_at = existing.approvedAt || now;
      }
      const { data, error } = await this.client
        .from("app_users")
        .update(updates)
        .eq("id", existing.id)
        .select("*")
        .single();
      if (error) throw error;
      return mapUser(data);
    }

    const defaultStatus: BuildAccessStatus = isAdmin
      ? "APPROVED"
      : input.defaultBuildAccessStatus || "NONE";

    const { data, error } = await this.client
      .from("app_users")
      .insert({
        id: input.id,
        email: norm,
        display_name: input.displayName || norm.split("@")[0] || "User",
        role: isAdmin ? "admin" : "user",
        build_access_status: defaultStatus,
        approved_at: defaultStatus === "APPROVED" ? now : null,
        approved_by: defaultStatus === "APPROVED" ? "system-auto" : null,
        is_guest: Boolean(input.isGuest) && !isAdmin,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapUser(data);
  }

  async listUsers(): Promise<AppUserRecord[]> {
    const { data, error } = await this.client.from("app_users").select("*").order("created_at", { ascending: false });
    if (error) throw error;
    return (data || []).map(mapUser);
  }

  async updateUserBuildAccess(params: {
    userId: string;
    buildAccessStatus: BuildAccessStatus;
    approvedBy: string;
    expiresAt?: string | null;
    apiQuotaLimit?: number | null;
    resetQuotaUsed?: boolean;
  }): Promise<AppUserRecord> {
    const target = await this.getUserById(params.userId);
    if (!target) throw new Error("User not found");
    const now = new Date().toISOString();

    if (isSoleAdminEmail(target.email)) {
      const { data, error } = await this.client
        .from("app_users")
        .update({ role: "admin", build_access_status: "APPROVED", updated_at: now })
        .eq("id", target.id)
        .select("*")
        .single();
      if (error) throw error;
      return mapUser(data);
    }

    const updates: Record<string, unknown> = {
      role: "user",
      build_access_status: params.buildAccessStatus,
      updated_at: now,
    };
    if (params.buildAccessStatus === "APPROVED") {
      updates.approved_at = now;
      updates.approved_by = params.approvedBy;
    }
    if (params.expiresAt !== undefined) updates.expires_at = params.expiresAt;
    if (params.apiQuotaLimit !== undefined) updates.api_quota_limit = params.apiQuotaLimit;
    if (params.resetQuotaUsed) updates.api_quota_used = 0;

    const { data, error } = await this.client
      .from("app_users")
      .update(updates)
      .eq("id", target.id)
      .select("*")
      .single();
    if (error) throw error;
    return mapUser(data);
  }

  async incrementUserQuotaUsed(userId: string, amount = 1): Promise<AppUserRecord | null> {
    const current = await this.getUserById(userId);
    if (!current) return null;
    const { data, error } = await this.client
      .from("app_users")
      .update({
        api_quota_used: (current.apiQuotaUsed || 0) + amount,
        updated_at: new Date().toISOString(),
      })
      .eq("id", userId)
      .select("*")
      .single();
    if (error) throw error;
    return mapUser(data);
  }

  async ensureSoleAdmin(email: string, id?: string): Promise<AppUserRecord> {
    const norm = normalizeEmail(email);
    if (!isSoleAdminEmail(norm)) {
      throw new Error(`Access denied: Only ${SOLE_ADMIN_EMAIL} is permitted to hold the admin role.`);
    }
    const now = new Date().toISOString();
    // Ensure no other email holds admin
    await this.client
      .from("app_users")
      .update({ role: "user", updated_at: now })
      .neq("email", SOLE_ADMIN_EMAIL)
      .eq("role", "admin");

    const existing = await this.getUserByEmail(SOLE_ADMIN_EMAIL);
    if (existing) {
      const { data, error } = await this.client
        .from("app_users")
        .update({
          role: "admin",
          build_access_status: "APPROVED",
          approved_at: existing.approvedAt || now,
          updated_at: now,
        })
        .eq("id", existing.id)
        .select("*")
        .single();
      if (error) throw error;
      return mapUser(data);
    }

    const { data, error } = await this.client
      .from("app_users")
      .insert({
        id: id || "b636edec-74a0-4961-8521-887fd8a90c69",
        email: SOLE_ADMIN_EMAIL,
        display_name: "Sangini Tripathi",
        role: "admin",
        build_access_status: "APPROVED",
        approved_at: now,
        approved_by: "system-promote",
        is_guest: false,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapUser(data);
  }

  async createAccessRequest(input: CreateAccessRequestInput): Promise<AccessRequestRecord> {
    const { data: existing } = await this.client
      .from("access_requests")
      .select("*")
      .eq("user_id", input.userId)
      .eq("status", "PENDING")
      .maybeSingle();

    const now = new Date().toISOString();
    if (existing) {
      const { data, error } = await this.client
        .from("access_requests")
        .update({
          reason: input.reason || existing.reason,
          requested_expiry: input.requestedExpiry ?? existing.requested_expiry,
          updated_at: now,
        })
        .eq("id", existing.id)
        .select("*")
        .single();
      if (error) throw error;
      return mapRequest(data);
    }

    const { data, error } = await this.client
      .from("access_requests")
      .insert({
        id: uid("req"),
        user_id: input.userId,
        email: normalizeEmail(input.email),
        display_name: input.displayName || normalizeEmail(input.email).split("@")[0] || "Guest",
        is_guest: input.isGuest,
        reason: input.reason.trim().slice(0, 600),
        status: "PENDING",
        requested_expiry: input.requestedExpiry || null,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapRequest(data);
  }

  async getAccessRequestById(id: string): Promise<AccessRequestRecord | null> {
    const { data, error } = await this.client
      .from("access_requests")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    return data ? mapRequest(data) : null;
  }

  async getLatestAccessRequestForUser(userId: string): Promise<AccessRequestRecord | null> {
    const { data, error } = await this.client
      .from("access_requests")
      .select("*")
      .eq("user_id", userId)
      .order("created_at", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) throw error;
    return data ? mapRequest(data) : null;
  }

  async listAccessRequests(status?: AccessRequestStatus | "ALL"): Promise<AccessRequestRecord[]> {
    let query = this.client
      .from("access_requests")
      .select("*")
      .order("created_at", { ascending: false });
    if (status && status !== "ALL") query = query.eq("status", status);
    const { data, error } = await query;
    if (error) throw error;
    const rows = (data || []).map(mapRequest);
    const users = await this.listUsers();
    const userMap = new Map(users.map((u) => [u.id, u]));
    return rows.map((r) => {
      const u = userMap.get(r.userId);
      return {
        ...r,
        quotaLimit: u?.apiQuotaLimit ?? null,
        quotaUsed: u?.apiQuotaUsed ?? 0,
        expiresAt: u?.expiresAt ?? null,
        buildAccessStatus: u?.buildAccessStatus,
      };
    });
  }

  async countPendingAccessRequests(): Promise<number> {
    const { count, error } = await this.client
      .from("access_requests")
      .select("id", { count: "exact", head: true })
      .eq("status", "PENDING");
    if (error) throw error;
    return count || 0;
  }

  async updateAccessRequestDecision(params: {
    id: string;
    status: AccessRequestStatus;
    adminComment?: string | null;
    reviewedBy: string;
  }): Promise<AccessRequestRecord | null> {
    const now = new Date().toISOString();
    const updates: Record<string, unknown> = {
      status: params.status,
      reviewed_by: params.reviewedBy,
      reviewed_at: now,
      updated_at: now,
    };
    if (params.adminComment !== undefined) updates.admin_comment = params.adminComment;
    const { data, error } = await this.client
      .from("access_requests")
      .update(updates)
      .eq("id", params.id)
      .select("*")
      .maybeSingle();
    if (error) throw error;
    return data ? mapRequest(data) : null;
  }

  async listFeatureFlags(includeNonLive: boolean): Promise<FeatureFlagRecord[]> {
    let query = this.client.from("feature_flags").select("*").order("updated_at", { ascending: false });
    if (!includeNonLive) query = query.in("status", ["APPROVED", "LIVE"]);
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map(mapFlag);
  }

  async getFeatureFlagById(id: string): Promise<FeatureFlagRecord | null> {
    const { data, error } = await this.client.from("feature_flags").select("*").eq("id", id).maybeSingle();
    if (error) throw error;
    return data ? mapFlag(data) : null;
  }

  async createFeatureFlag(input: CreateFeatureFlagInput): Promise<FeatureFlagRecord> {
    const cleanKey = input.key
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_]+/g, "_")
      .replace(/^_+|_+$/g, "");
    const now = new Date().toISOString();
    const { data, error } = await this.client
      .from("feature_flags")
      .insert({
        id: uid("flag"),
        key: cleanKey,
        name: input.name.trim(),
        description: input.description.trim(),
        status: "IN_TESTING",
        version: 1,
        before_preview_url: input.beforePreviewUrl || null,
        after_preview_url: input.afterPreviewUrl || null,
        before_summary: input.beforeSummary || "",
        after_summary: input.afterSummary || "",
        before_snapshot_json: input.beforeSnapshotJson || null,
        after_snapshot_json: input.afterSnapshotJson || null,
        created_by: input.actorEmail,
        updated_by: input.actorEmail,
        created_at: now,
        updated_at: now,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapFlag(data);
  }

  async updateFeatureFlag(input: UpdateFeatureFlagInput): Promise<FeatureFlagRecord | null> {
    const current = await this.getFeatureFlagById(input.id);
    if (!current) return null;
    const updates: Record<string, unknown> = {
      version: current.version + 1,
      updated_by: input.actorEmail,
      updated_at: new Date().toISOString(),
    };
    if (input.name !== undefined) updates.name = input.name.trim();
    if (input.description !== undefined) updates.description = input.description.trim();
    if (input.beforePreviewUrl !== undefined) updates.before_preview_url = input.beforePreviewUrl;
    if (input.afterPreviewUrl !== undefined) updates.after_preview_url = input.afterPreviewUrl;
    if (input.beforeSummary !== undefined) updates.before_summary = input.beforeSummary;
    if (input.afterSummary !== undefined) updates.after_summary = input.afterSummary;
    if (input.beforeSnapshotJson !== undefined) updates.before_snapshot_json = input.beforeSnapshotJson;
    if (input.afterSnapshotJson !== undefined) updates.after_snapshot_json = input.afterSnapshotJson;
    const { data, error } = await this.client
      .from("feature_flags")
      .update(updates)
      .eq("id", input.id)
      .select("*")
      .maybeSingle();
    if (error) throw error;
    return data ? mapFlag(data) : null;
  }

  async decideFeatureFlag(params: {
    id: string;
    status: FeatureFlagStatus;
    adminComment?: string | null;
    actorEmail: string;
    isRollback?: boolean;
  }): Promise<FeatureFlagRecord | null> {
    const current = await this.getFeatureFlagById(params.id);
    if (!current) return null;
    const now = new Date().toISOString();
    const updates: Record<string, unknown> = {
      previous_status: current.status,
      status: params.status,
      updated_by: params.actorEmail,
      updated_at: now,
    };
    if (params.adminComment !== undefined) updates.admin_comment = params.adminComment;
    if (params.status === "APPROVED" || params.status === "LIVE") updates.approved_at = now;
    if (params.isRollback) updates.rolled_back_at = now;

    const { data, error } = await this.client
      .from("feature_flags")
      .update(updates)
      .eq("id", params.id)
      .select("*")
      .maybeSingle();
    if (error) throw error;
    return data ? mapFlag(data) : null;
  }

  async getAdminTotp(userId: string): Promise<AdminTotpRecord | null> {
    const { data, error } = await this.client
      .from("admin_totp_credentials")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) throw error;
    return data ? mapTotp(data) : null;
  }

  async saveAdminTotp(record: AdminTotpRecord): Promise<AdminTotpRecord> {
    const { data, error } = await this.client
      .from("admin_totp_credentials")
      .upsert({
        user_id: record.userId,
        secret_encrypted: record.secretEncrypted,
        is_enabled: record.isEnabled,
        recovery_code_hashes: record.recoveryCodeHashes,
        last_used_step: record.lastUsedStep,
        enrolled_at: record.enrolledAt,
        updated_at: record.updatedAt,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapTotp(data);
  }

  async createAdminSession(record: AdminSessionRecord): Promise<AdminSessionRecord> {
    const { data, error } = await this.client
      .from("admin_sessions")
      .insert({
        id: record.id,
        user_id: record.userId,
        created_at: record.createdAt,
        last_active_at: record.lastActiveAt,
        expires_at: record.expiresAt,
        idle_expires_at: record.idleExpiresAt,
        revoked_at: record.revokedAt,
        ip_prefix: record.ipPrefix,
        user_agent: record.userAgent,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapSession(data);
  }

  async getAdminSession(idHash: string): Promise<AdminSessionRecord | null> {
    const { data, error } = await this.client
      .from("admin_sessions")
      .select("*")
      .eq("id", idHash)
      .maybeSingle();
    if (error) throw error;
    return data ? mapSession(data) : null;
  }

  async touchAdminSession(idHash: string, lastActiveAt: string, idleExpiresAt: string): Promise<void> {
    await this.client
      .from("admin_sessions")
      .update({ last_active_at: lastActiveAt, idle_expires_at: idleExpiresAt })
      .eq("id", idHash);
  }

  async revokeAdminSession(idHash: string): Promise<void> {
    await this.client
      .from("admin_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("id", idHash);
  }

  async revokeAllAdminSessions(userId: string): Promise<number> {
    const { data, error } = await this.client
      .from("admin_sessions")
      .update({ revoked_at: new Date().toISOString() })
      .eq("user_id", userId)
      .is("revoked_at", null)
      .select("id");
    if (error) throw error;
    return (data || []).length;
  }

  async listActiveAdminSessions(userId: string): Promise<AdminSessionRecord[]> {
    const nowIso = new Date().toISOString();
    const { data, error } = await this.client
      .from("admin_sessions")
      .select("*")
      .eq("user_id", userId)
      .is("revoked_at", null)
      .gt("expires_at", nowIso)
      .gt("idle_expires_at", nowIso)
      .order("created_at", { ascending: false });
    if (error) throw error;
    return (data || []).map(mapSession);
  }

  async appendAuditLog(entry: Omit<AuditLogRecord, "id" | "createdAt">): Promise<AuditLogRecord> {
    const { data, error } = await this.client
      .from("audit_logs")
      .insert({
        id: uid("aud"),
        actor_id: entry.actorId,
        actor_email: entry.actorEmail,
        action: entry.action,
        target_type: entry.targetType,
        target_id: entry.targetId,
        before_state: entry.beforeState,
        after_state: entry.afterState,
        comment: entry.comment,
        ip_prefix: entry.ipPrefix,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapAudit(data);
  }

  async listAuditLogs(limit = 100, actionFilter?: string): Promise<AuditLogRecord[]> {
    let query = this.client
      .from("audit_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(Math.min(500, Math.max(1, limit)));
    if (actionFilter && actionFilter.trim()) {
      query = query.ilike("action", `%${actionFilter.trim()}%`);
    }
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map(mapAudit);
  }

  async appendApiUsageLog(
    entry: Omit<ApiUsageLogRecord, "id" | "createdAt">
  ): Promise<ApiUsageLogRecord> {
    const { data, error } = await this.client
      .from("api_usage_logs")
      .insert({
        id: uid("use"),
        user_id: entry.userId,
        email: entry.email,
        route: entry.route,
        method: entry.method,
        tier: entry.tier,
        provider: entry.provider,
        status_code: entry.statusCode,
        allowed: entry.allowed,
        block_reason: entry.blockReason,
        quota_cost: entry.quotaCost,
        duration_ms: entry.durationMs,
      })
      .select("*")
      .single();
    if (error) throw error;
    return mapUsage(data);
  }

  async listApiUsageLogs(limit = 150, tierFilter?: string): Promise<ApiUsageLogRecord[]> {
    let query = this.client
      .from("api_usage_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(Math.min(500, Math.max(1, limit)));
    if (tierFilter && tierFilter.trim() && tierFilter !== "all") {
      query = query.eq("tier", tierFilter.trim().toLowerCase());
    }
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map(mapUsage);
  }
}
