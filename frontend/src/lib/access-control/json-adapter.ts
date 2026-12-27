import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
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

function resolveDataRoot(): string {
  const base = process.cwd().endsWith("frontend")
    ? path.resolve(process.cwd(), "..", ".data")
    : path.resolve(process.cwd(), ".data");
  try {
    if (!fs.existsSync(base)) fs.mkdirSync(base, { recursive: true });
    return base;
  } catch {
    return os.tmpdir();
  }
}

function resolveAcDir(): string {
  const dir = path.join(resolveDataRoot(), "access-control");
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    return os.tmpdir();
  }
}

function uid(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
}

const DEFAULT_SEED_FLAGS = (): FeatureFlagRecord[] => {
  const now = new Date().toISOString();
  return [
    {
      id: "flag_voice_stream_captions",
      key: "voice_stream_captions",
      name: "Live Voice Transcript Captions",
      description:
        "Displays a subtle real-time caption ribbon under the voice orb while Rex speaks or listens.",
      status: "IN_TESTING",
      version: 1,
      previousStatus: null,
      beforePreviewUrl: null,
      afterPreviewUrl: null,
      beforeSummary:
        "Voice orb shows only the animated ring state with no live spoken caption line until the turn completes.",
      afterSummary:
        "Compact single-line transcript caption appears directly below the voice orb with live barge-in highlight.",
      beforeSnapshotJson: {
        surface: "Voice Orb Panel",
        controls: ["Orb Ring", "Mute Toggle"],
        captionRibbon: false,
        contrastRatio: "4.8:1",
      },
      afterSnapshotJson: {
        surface: "Voice Orb Panel",
        controls: ["Orb Ring", "Mute Toggle", "Live Caption Strip"],
        captionRibbon: true,
        contrastRatio: "7.2:1",
      },
      adminComment: null,
      createdBy: SOLE_ADMIN_EMAIL,
      updatedBy: SOLE_ADMIN_EMAIL,
      approvedAt: null,
      rolledBackAt: null,
      createdAt: now,
      updatedAt: now,
    },
    {
      id: "flag_inline_diff_preview",
      key: "inline_diff_preview",
      name: "Side-by-Side Build Diff Inspector",
      description:
        "Adds a compact changed-files diff toggle inside the workspace Preview header after a build finishes.",
      status: "IN_TESTING",
      version: 1,
      previousStatus: null,
      beforePreviewUrl: null,
      afterPreviewUrl: null,
      beforeSummary: "Workspace header offers Preview and Code tabs with full-file editor view only.",
      afterSummary:
        "Adds a Diff toggle displaying added/removed lines in tabular monospace alongside the live Preview.",
      beforeSnapshotJson: {
        surface: "Workspace Header",
        tabs: ["Preview", "Code"],
        diffToggle: false,
      },
      afterSnapshotJson: {
        surface: "Workspace Header",
        tabs: ["Preview", "Code", "Diff"],
        diffToggle: true,
        lineNumbers: "tabular-nums",
      },
      adminComment: null,
      createdBy: SOLE_ADMIN_EMAIL,
      updatedBy: SOLE_ADMIN_EMAIL,
      approvedAt: null,
      rolledBackAt: null,
      createdAt: now,
      updatedAt: now,
    },
  ];
};

export class JsonAccessControlStore implements AccessControlStore {
  readonly backend = "json" as const;
  private mutex: Promise<void> = Promise.resolve();
  private bootstrapped = false;

  private filePath(name: string): string {
    return path.join(resolveAcDir(), `${name}.json`);
  }

  private withLock<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.mutex.then(fn, fn);
    this.mutex = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private readJson<T>(name: string, fallback: T): T {
    try {
      const p = this.filePath(name);
      if (!fs.existsSync(p)) return fallback;
      const raw = fs.readFileSync(p, "utf-8");
      if (!raw.trim()) return fallback;
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  private writeJson<T>(name: string, data: T): void {
    const target = this.filePath(name);
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf-8");
    fs.renameSync(tmp, target);
  }

  private bootstrapSync(): void {
    if (this.bootstrapped) return;
    this.bootstrapped = true;

    const users = this.readJson<AppUserRecord[]>("users", []);
    let changed = false;
    const now = new Date().toISOString();

    const ensureUser = (
      id: string,
      email: string,
      displayName: string,
      status: BuildAccessStatus
    ) => {
      const norm = normalizeEmail(email);
      const isAdmin = isSoleAdminEmail(norm);
      const existing = users.find((u) => normalizeEmail(u.email) === norm);
      if (!existing) {
        users.push({
          id,
          email: norm,
          displayName,
          role: isAdmin ? "admin" : "user",
          buildAccessStatus: isAdmin ? "APPROVED" : status,
          approvedAt: isAdmin || status === "APPROVED" ? now : null,
          approvedBy: isAdmin || status === "APPROVED" ? "system-bootstrap" : null,
          expiresAt: null,
          apiQuotaLimit: null,
          apiQuotaUsed: 0,
          isGuest: false,
          createdAt: now,
          updatedAt: now,
        });
        changed = true;
      } else {
        const expectedRole = isAdmin ? "admin" : "user";
        if (existing.role !== expectedRole) {
          existing.role = expectedRole;
          changed = true;
        }
        if (isAdmin && existing.buildAccessStatus !== "APPROVED") {
          existing.buildAccessStatus = "APPROVED";
          existing.approvedAt = existing.approvedAt || now;
          changed = true;
        }
      }
    };

    // Sole admin (always present and approved)
    ensureUser("b636edec-74a0-4961-8521-887fd8a90c69", SOLE_ADMIN_EMAIL, "Sangini Tripathi", "APPROVED");

    // Import existing .data/profiles.json users (only sole admin is auto-approved; all others require build approval)
    try {
      const profilesPath = path.join(resolveDataRoot(), "profiles.json");
      if (fs.existsSync(profilesPath)) {
        const raw = fs.readFileSync(profilesPath, "utf-8");
        const profiles = JSON.parse(raw) as Record<
          string,
          { fullName?: string; username?: string; ownerEmail?: string }
        >;
        for (const [key, profile] of Object.entries(profiles)) {
          if (!key || key === "default") continue;
          const email = normalizeEmail(profile?.ownerEmail || (key.includes("@") ? key : ""));
          if (!email || !email.includes("@")) continue;
          const name = profile?.fullName || profile?.username || email.split("@")[0];
          const id = isSoleAdminEmail(email)
            ? "b636edec-74a0-4961-8521-887fd8a90c69"
            : `existing_${crypto.createHash("sha256").update(email).digest("hex").slice(0, 12)}`;
          ensureUser(id, email, name, isSoleAdminEmail(email) ? "APPROVED" : "NONE");
        }
      }
    } catch {}

    if (changed || !fs.existsSync(this.filePath("users"))) {
      this.writeJson("users", users);
    }

    if (!fs.existsSync(this.filePath("feature-flags"))) {
      this.writeJson("feature-flags", DEFAULT_SEED_FLAGS());
    }
    if (!fs.existsSync(this.filePath("access-requests"))) {
      this.writeJson("access-requests", []);
    }
    if (!fs.existsSync(this.filePath("admin-totp"))) {
      this.writeJson("admin-totp", []);
    }
    if (!fs.existsSync(this.filePath("admin-sessions"))) {
      this.writeJson("admin-sessions", []);
    }
    if (!fs.existsSync(this.filePath("audit-logs"))) {
      this.writeJson("audit-logs", []);
    }
    if (!fs.existsSync(this.filePath("api-usage-logs"))) {
      this.writeJson("api-usage-logs", []);
    }
  }

  private enforceSingleAdmin(user: AppUserRecord): AppUserRecord {
    const isAdmin = isSoleAdminEmail(user.email);
    if (isAdmin) {
      return { ...user, email: SOLE_ADMIN_EMAIL, role: "admin" };
    }
    return { ...user, role: "user" };
  }

  async getUserById(id: string): Promise<AppUserRecord | null> {
    this.bootstrapSync();
    const users = this.readJson<AppUserRecord[]>("users", []);
    const found = users.find((u) => u.id === id) || null;
    return found ? this.enforceSingleAdmin(found) : null;
  }

  async getUserByEmail(email: string): Promise<AppUserRecord | null> {
    this.bootstrapSync();
    const norm = normalizeEmail(email);
    if (!norm) return null;
    const users = this.readJson<AppUserRecord[]>("users", []);
    const found = users.find((u) => normalizeEmail(u.email) === norm) || null;
    return found ? this.enforceSingleAdmin(found) : null;
  }

  async upsertUser(input: UpsertUserInput): Promise<AppUserRecord> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const users = this.readJson<AppUserRecord[]>("users", []);
      const norm = normalizeEmail(input.email);
      const isAdmin = isSoleAdminEmail(norm);
      const now = new Date().toISOString();

      let existing = users.find(
        (u) => u.id === input.id || (norm && normalizeEmail(u.email) === norm)
      );
      if (existing) {
        if (input.displayName && !existing.displayName) {
          existing.displayName = input.displayName;
        }
        existing.role = isAdmin ? "admin" : "user";
        if (isAdmin && existing.buildAccessStatus !== "APPROVED") {
          existing.buildAccessStatus = "APPROVED";
          existing.approvedAt = existing.approvedAt || now;
        }
        existing.updatedAt = now;
        this.writeJson("users", users);
        return this.enforceSingleAdmin(existing);
      }

      const defaultStatus: BuildAccessStatus = isAdmin
        ? "APPROVED"
        : input.defaultBuildAccessStatus || "NONE";

      const created: AppUserRecord = {
        id: input.id,
        email: norm,
        displayName: input.displayName || norm.split("@")[0] || "User",
        role: isAdmin ? "admin" : "user",
        buildAccessStatus: defaultStatus,
        approvedAt: defaultStatus === "APPROVED" ? now : null,
        approvedBy: defaultStatus === "APPROVED" ? "system-auto" : null,
        expiresAt: null,
        apiQuotaLimit: null,
        apiQuotaUsed: 0,
        isGuest: Boolean(input.isGuest) && !isAdmin,
        createdAt: now,
        updatedAt: now,
      };
      users.push(created);
      this.writeJson("users", users);
      return this.enforceSingleAdmin(created);
    });
  }

  async listUsers(): Promise<AppUserRecord[]> {
    this.bootstrapSync();
    return this.readJson<AppUserRecord[]>("users", []).map((u) => this.enforceSingleAdmin(u));
  }

  async updateUserBuildAccess(params: {
    userId: string;
    buildAccessStatus: BuildAccessStatus;
    approvedBy: string;
    expiresAt?: string | null;
    apiQuotaLimit?: number | null;
    resetQuotaUsed?: boolean;
  }): Promise<AppUserRecord> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const users = this.readJson<AppUserRecord[]>("users", []);
      const idx = users.findIndex((u) => u.id === params.userId);
      if (idx === -1) throw new Error("User not found");
      const target = users[idx];
      const now = new Date().toISOString();

      // Sole admin always stays approved & admin
      if (isSoleAdminEmail(target.email)) {
        target.role = "admin";
        target.buildAccessStatus = "APPROVED";
        target.updatedAt = now;
        this.writeJson("users", users);
        return this.enforceSingleAdmin(target);
      }

      target.role = "user";
      target.buildAccessStatus = params.buildAccessStatus;
      if (params.buildAccessStatus === "APPROVED") {
        target.approvedAt = now;
        target.approvedBy = params.approvedBy;
      }
      if (params.expiresAt !== undefined) {
        target.expiresAt = params.expiresAt;
      }
      if (params.apiQuotaLimit !== undefined) {
        target.apiQuotaLimit = params.apiQuotaLimit;
      }
      if (params.resetQuotaUsed) {
        target.apiQuotaUsed = 0;
      }
      target.updatedAt = now;
      this.writeJson("users", users);
      return this.enforceSingleAdmin(target);
    });
  }

  async incrementUserQuotaUsed(userId: string, amount = 1): Promise<AppUserRecord | null> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const users = this.readJson<AppUserRecord[]>("users", []);
      const target = users.find((u) => u.id === userId);
      if (!target) return null;
      target.apiQuotaUsed = Math.max(0, (target.apiQuotaUsed || 0) + amount);
      target.updatedAt = new Date().toISOString();
      this.writeJson("users", users);
      return this.enforceSingleAdmin(target);
    });
  }

  async ensureSoleAdmin(email: string, id?: string): Promise<AppUserRecord> {
    const norm = normalizeEmail(email);
    if (!isSoleAdminEmail(norm)) {
      throw new Error(
        `Access denied: Only ${SOLE_ADMIN_EMAIL} is permitted to hold the admin role.`
      );
    }
    return this.withLock(async () => {
      this.bootstrapSync();
      const users = this.readJson<AppUserRecord[]>("users", []);
      const now = new Date().toISOString();
      // Demote any stray record mistakenly marked admin
      for (const u of users) {
        if (!isSoleAdminEmail(u.email) && u.role === "admin") {
          u.role = "user";
          u.updatedAt = now;
        }
      }
      let admin = users.find((u) => isSoleAdminEmail(u.email));
      if (!admin) {
        admin = {
          id: id || "b636edec-74a0-4961-8521-887fd8a90c69",
          email: SOLE_ADMIN_EMAIL,
          displayName: "Sangini Tripathi",
          role: "admin",
          buildAccessStatus: "APPROVED",
          approvedAt: now,
          approvedBy: "system-promote",
          expiresAt: null,
          apiQuotaLimit: null,
          apiQuotaUsed: 0,
          isGuest: false,
          createdAt: now,
          updatedAt: now,
        };
        users.push(admin);
      } else {
        admin.role = "admin";
        admin.buildAccessStatus = "APPROVED";
        admin.approvedAt = admin.approvedAt || now;
        admin.updatedAt = now;
      }
      this.writeJson("users", users);
      return this.enforceSingleAdmin(admin);
    });
  }

  async createAccessRequest(input: CreateAccessRequestInput): Promise<AccessRequestRecord> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const requests = this.readJson<AccessRequestRecord[]>("access-requests", []);
      const now = new Date().toISOString();

      // Return existing pending request instead of creating duplicates
      const existingPending = requests.find(
        (r) => r.userId === input.userId && r.status === "PENDING"
      );
      if (existingPending) {
        existingPending.reason = input.reason || existingPending.reason;
        existingPending.requestedExpiry = input.requestedExpiry ?? existingPending.requestedExpiry;
        existingPending.updatedAt = now;
        this.writeJson("access-requests", requests);
        return existingPending;
      }

      const record: AccessRequestRecord = {
        id: uid("req"),
        userId: input.userId,
        email: normalizeEmail(input.email),
        displayName: input.displayName || normalizeEmail(input.email).split("@")[0] || "Guest",
        isGuest: input.isGuest,
        reason: input.reason.trim().slice(0, 600),
        status: "PENDING",
        adminComment: null,
        reviewedBy: null,
        reviewedAt: null,
        requestedExpiry: input.requestedExpiry || null,
        createdAt: now,
        updatedAt: now,
      };
      requests.unshift(record);
      this.writeJson("access-requests", requests);
      return record;
    });
  }

  async getAccessRequestById(id: string): Promise<AccessRequestRecord | null> {
    this.bootstrapSync();
    return this.readJson<AccessRequestRecord[]>("access-requests", []).find((r) => r.id === id) || null;
  }

  async getLatestAccessRequestForUser(userId: string): Promise<AccessRequestRecord | null> {
    this.bootstrapSync();
    const requests = this.readJson<AccessRequestRecord[]>("access-requests", []);
    const mine = requests
      .filter((r) => r.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return mine[0] || null;
  }

  async listAccessRequests(status?: AccessRequestStatus | "ALL"): Promise<AccessRequestRecord[]> {
    this.bootstrapSync();
    const requests = this.readJson<AccessRequestRecord[]>("access-requests", []);
    const users = this.readJson<AppUserRecord[]>("users", []);
    const userMap = new Map(users.map((u) => [u.id, u]));

    return requests
      .filter((r) => !status || status === "ALL" || r.status === status)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map((r) => {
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
    this.bootstrapSync();
    const requests = this.readJson<AccessRequestRecord[]>("access-requests", []);
    return requests.filter((r) => r.status === "PENDING").length;
  }

  async updateAccessRequestDecision(params: {
    id: string;
    status: AccessRequestStatus;
    adminComment?: string | null;
    reviewedBy: string;
  }): Promise<AccessRequestRecord | null> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const requests = this.readJson<AccessRequestRecord[]>("access-requests", []);
      const target = requests.find((r) => r.id === params.id);
      if (!target) return null;
      const now = new Date().toISOString();
      target.status = params.status;
      if (params.adminComment !== undefined) target.adminComment = params.adminComment;
      target.reviewedBy = params.reviewedBy;
      target.reviewedAt = now;
      target.updatedAt = now;
      this.writeJson("access-requests", requests);
      return target;
    });
  }

  async listFeatureFlags(includeNonLive: boolean): Promise<FeatureFlagRecord[]> {
    this.bootstrapSync();
    const flags = this.readJson<FeatureFlagRecord[]>("feature-flags", []);
    const filtered = includeNonLive
      ? flags
      : flags.filter((f) => f.status === "APPROVED" || f.status === "LIVE");
    return filtered.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getFeatureFlagById(id: string): Promise<FeatureFlagRecord | null> {
    this.bootstrapSync();
    return this.readJson<FeatureFlagRecord[]>("feature-flags", []).find((f) => f.id === id) || null;
  }

  async createFeatureFlag(input: CreateFeatureFlagInput): Promise<FeatureFlagRecord> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const flags = this.readJson<FeatureFlagRecord[]>("feature-flags", []);
      const cleanKey = input.key
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_]+/g, "_")
        .replace(/^_+|_+$/g, "");
      if (!cleanKey) throw new Error("Feature key is required.");
      if (flags.some((f) => f.key === cleanKey)) {
        throw new Error(`Feature flag with key "${cleanKey}" already exists.`);
      }
      const now = new Date().toISOString();
      const record: FeatureFlagRecord = {
        id: uid("flag"),
        key: cleanKey,
        name: input.name.trim(),
        description: input.description.trim(),
        status: "IN_TESTING",
        version: 1,
        previousStatus: null,
        beforePreviewUrl: input.beforePreviewUrl || null,
        afterPreviewUrl: input.afterPreviewUrl || null,
        beforeSummary: input.beforeSummary || "",
        afterSummary: input.afterSummary || "",
        beforeSnapshotJson: input.beforeSnapshotJson || null,
        afterSnapshotJson: input.afterSnapshotJson || null,
        adminComment: null,
        createdBy: input.actorEmail,
        updatedBy: input.actorEmail,
        approvedAt: null,
        rolledBackAt: null,
        createdAt: now,
        updatedAt: now,
      };
      flags.unshift(record);
      this.writeJson("feature-flags", flags);
      return record;
    });
  }

  async updateFeatureFlag(input: UpdateFeatureFlagInput): Promise<FeatureFlagRecord | null> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const flags = this.readJson<FeatureFlagRecord[]>("feature-flags", []);
      const target = flags.find((f) => f.id === input.id);
      if (!target) return null;
      if (input.name !== undefined) target.name = input.name.trim();
      if (input.description !== undefined) target.description = input.description.trim();
      if (input.beforePreviewUrl !== undefined) target.beforePreviewUrl = input.beforePreviewUrl;
      if (input.afterPreviewUrl !== undefined) target.afterPreviewUrl = input.afterPreviewUrl;
      if (input.beforeSummary !== undefined) target.beforeSummary = input.beforeSummary;
      if (input.afterSummary !== undefined) target.afterSummary = input.afterSummary;
      if (input.beforeSnapshotJson !== undefined) target.beforeSnapshotJson = input.beforeSnapshotJson;
      if (input.afterSnapshotJson !== undefined) target.afterSnapshotJson = input.afterSnapshotJson;
      target.version += 1;
      target.updatedBy = input.actorEmail;
      target.updatedAt = new Date().toISOString();
      this.writeJson("feature-flags", flags);
      return target;
    });
  }

  async decideFeatureFlag(params: {
    id: string;
    status: FeatureFlagStatus;
    adminComment?: string | null;
    actorEmail: string;
    isRollback?: boolean;
  }): Promise<FeatureFlagRecord | null> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const flags = this.readJson<FeatureFlagRecord[]>("feature-flags", []);
      const target = flags.find((f) => f.id === params.id);
      if (!target) return null;
      const now = new Date().toISOString();
      target.previousStatus = target.status;
      target.status = params.status;
      if (params.adminComment !== undefined) target.adminComment = params.adminComment;
      target.updatedBy = params.actorEmail;
      target.updatedAt = now;
      if (params.status === "APPROVED" || params.status === "LIVE") {
        target.approvedAt = now;
      }
      if (params.isRollback) {
        target.rolledBackAt = now;
      }
      this.writeJson("feature-flags", flags);
      return target;
    });
  }

  async getAdminTotp(userId: string): Promise<AdminTotpRecord | null> {
    this.bootstrapSync();
    return this.readJson<AdminTotpRecord[]>("admin-totp", []).find((r) => r.userId === userId) || null;
  }

  async saveAdminTotp(record: AdminTotpRecord): Promise<AdminTotpRecord> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const records = this.readJson<AdminTotpRecord[]>("admin-totp", []);
      const idx = records.findIndex((r) => r.userId === record.userId);
      if (idx === -1) records.push(record);
      else records[idx] = record;
      this.writeJson("admin-totp", records);
      return record;
    });
  }

  async createAdminSession(record: AdminSessionRecord): Promise<AdminSessionRecord> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const sessions = this.readJson<AdminSessionRecord[]>("admin-sessions", []);
      sessions.unshift(record);
      // Keep recent 100 sessions
      this.writeJson("admin-sessions", sessions.slice(0, 100));
      return record;
    });
  }

  async getAdminSession(idHash: string): Promise<AdminSessionRecord | null> {
    this.bootstrapSync();
    return this.readJson<AdminSessionRecord[]>("admin-sessions", []).find((s) => s.id === idHash) || null;
  }

  async touchAdminSession(idHash: string, lastActiveAt: string, idleExpiresAt: string): Promise<void> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const sessions = this.readJson<AdminSessionRecord[]>("admin-sessions", []);
      const target = sessions.find((s) => s.id === idHash);
      if (!target) return;
      target.lastActiveAt = lastActiveAt;
      target.idleExpiresAt = idleExpiresAt;
      this.writeJson("admin-sessions", sessions);
    });
  }

  async revokeAdminSession(idHash: string): Promise<void> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const sessions = this.readJson<AdminSessionRecord[]>("admin-sessions", []);
      const target = sessions.find((s) => s.id === idHash);
      if (!target) return;
      target.revokedAt = new Date().toISOString();
      this.writeJson("admin-sessions", sessions);
    });
  }

  async revokeAllAdminSessions(userId: string): Promise<number> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const sessions = this.readJson<AdminSessionRecord[]>("admin-sessions", []);
      const now = new Date().toISOString();
      let count = 0;
      for (const s of sessions) {
        if (s.userId === userId && !s.revokedAt) {
          s.revokedAt = now;
          count++;
        }
      }
      this.writeJson("admin-sessions", sessions);
      return count;
    });
  }

  async listActiveAdminSessions(userId: string): Promise<AdminSessionRecord[]> {
    this.bootstrapSync();
    const now = Date.now();
    return this.readJson<AdminSessionRecord[]>("admin-sessions", []).filter(
      (s) =>
        s.userId === userId &&
        !s.revokedAt &&
        Date.parse(s.expiresAt) > now &&
        Date.parse(s.idleExpiresAt) > now
    );
  }

  async appendAuditLog(entry: Omit<AuditLogRecord, "id" | "createdAt">): Promise<AuditLogRecord> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const logs = this.readJson<AuditLogRecord[]>("audit-logs", []);
      const record: AuditLogRecord = {
        ...entry,
        id: uid("aud"),
        createdAt: new Date().toISOString(),
      };
      logs.unshift(record);
      this.writeJson("audit-logs", logs.slice(0, 1000));
      return record;
    });
  }

  async listAuditLogs(limit = 100, actionFilter?: string): Promise<AuditLogRecord[]> {
    this.bootstrapSync();
    const logs = this.readJson<AuditLogRecord[]>("audit-logs", []);
    const clean = (actionFilter || "").trim().toLowerCase();
    return logs
      .filter((l) => !clean || l.action.toLowerCase().includes(clean))
      .slice(0, Math.min(500, Math.max(1, limit)));
  }

  async appendApiUsageLog(
    entry: Omit<ApiUsageLogRecord, "id" | "createdAt">
  ): Promise<ApiUsageLogRecord> {
    return this.withLock(async () => {
      this.bootstrapSync();
      const logs = this.readJson<ApiUsageLogRecord[]>("api-usage-logs", []);
      const record: ApiUsageLogRecord = {
        ...entry,
        id: uid("use"),
        createdAt: new Date().toISOString(),
      };
      logs.unshift(record);
      this.writeJson("api-usage-logs", logs.slice(0, 2000));
      return record;
    });
  }

  async listApiUsageLogs(limit = 150, tierFilter?: string): Promise<ApiUsageLogRecord[]> {
    this.bootstrapSync();
    const logs = this.readJson<ApiUsageLogRecord[]>("api-usage-logs", []);
    const clean = (tierFilter || "").trim().toLowerCase();
    return logs
      .filter((l) => !clean || clean === "all" || l.tier === clean)
      .slice(0, Math.min(500, Math.max(1, limit)));
  }
}
