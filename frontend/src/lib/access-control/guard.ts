import { NextRequest, NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import {
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SESSION_TIMEOUT_MS,
  GUEST_TOKEN_COOKIE_NAME,
  LOCAL_SESSION_COOKIE_NAME,
  SOLE_ADMIN_EMAIL,
  isSoleAdminEmail,
  normalizeEmail,
  type AccessStateSnapshot,
  type AdminSessionRecord,
  type ApiTier,
  type AppUserRecord,
  type BuildAccessErrorPayload,
} from "./types";
import { getAccessControlStore, isSupabaseAdminConfigured } from "./store";
import { hashOpaqueToken, verifyIdentityToken } from "./totp";
import { checkSlidingRateLimit, RATE_POLICIES, type RateLimitPolicy } from "./rate-limit";

export interface CallerIdentity {
  authenticated: boolean;
  isGuest: boolean;
  userId: string | null;
  email: string | null;
  displayName: string;
  source: "supabase_jwt" | "guest_token" | "local_token" | "anonymous";
}

interface SignedGuestPayload {
  kind: "guest";
  userId: string;
  email: string;
  displayName: string;
  exp: number;
}

interface SignedLocalAdminPayload {
  kind: "local_admin";
  userId: string;
  email: string;
  exp: number;
}

export function getClientIpPrefix(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for") || "";
  const raw = fwd.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "unknown";
  if (raw.includes(".")) {
    const parts = raw.split(".");
    return parts.length === 4 ? `${parts[0]}.${parts[1]}.${parts[2]}.0` : raw;
  }
  return raw.slice(0, 24);
}

/**
 * Checks whether a request cookie should carry Secure; SameSite=None; Partitioned.
 * Always use HttpOnly; SameSite=None; Secure; Partitioned in HTTPS/iframe contexts;
 * fall back safely on plain http://localhost so local verification works.
 */
export function buildCookieOptions(req: NextRequest, maxAgeSec: number) {
  const proto = req.headers.get("x-forwarded-proto") || (req.url.startsWith("https:") ? "https" : "http");
  const isHttps = proto.includes("https");
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: (isHttps ? "none" : "lax") as "none" | "lax",
    partitioned: isHttps,
    path: "/",
    maxAge: maxAgeSec,
  };
}

/**
 * Validates Origin header on state-changing admin requests to stop cross-site request forgery.
 */
export function validateCsrfOrigin(req: NextRequest): boolean {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return true;

  const origin = req.headers.get("origin");
  if (!origin) return true; // Non-browser API clients (curl, server-to-server)
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const requestHost = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").toLowerCase();
    if (!requestHost) return true;
    return originHost === requestHost;
  } catch {
    return false;
  }
}

export function isSupabaseAuthConfigured(): boolean {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
  const anon = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
  return Boolean(
    url &&
      anon &&
      !url.includes("your-project.supabase.co") &&
      !url.includes("placeholder.supabase.co")
  );
}

async function verifySupabaseJwt(token: string): Promise<{ id: string; email: string; name: string } | null> {
  if (!token || !isSupabaseAuthConfigured()) return null;
  try {
    const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || "").trim();
    const anon = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "").trim();
    const client = createClient(url, anon, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { data, error } = await client.auth.getUser(token);
    if (error || !data?.user?.email) return null;
    const meta = data.user.user_metadata || {};
    return {
      id: data.user.id,
      email: normalizeEmail(data.user.email),
      name: String(meta.full_name || meta.name || meta.username || data.user.email.split("@")[0]),
    };
  } catch {
    return null;
  }
}

/**
 * Resolves the caller's verified identity.
 * NEVER trusts client-supplied x-user-id / x-user-email headers for authorization.
 */
export async function resolveCallerIdentity(req: NextRequest): Promise<CallerIdentity> {
  // 1. Check Bearer Supabase JWT first
  const authHeader = req.headers.get("authorization") || "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    const token = authHeader.slice(7).trim();
    const jwtUser = await verifySupabaseJwt(token);
    if (jwtUser) {
      return {
        authenticated: true,
        isGuest: false,
        userId: jwtUser.id,
        email: jwtUser.email,
        displayName: jwtUser.name,
        source: "supabase_jwt",
      };
    }
    // Check if Bearer token is a server-signed guest token
    const signedGuest = verifyIdentityToken<SignedGuestPayload>(token);
    if (signedGuest && signedGuest.kind === "guest") {
      return {
        authenticated: false,
        isGuest: true,
        userId: signedGuest.userId,
        email: normalizeEmail(signedGuest.email),
        displayName: signedGuest.displayName || "Guest User",
        source: "guest_token",
      };
    }
  }

  // 2. Check server-signed guest cookie
  const guestCookie =
    req.cookies.get(GUEST_TOKEN_COOKIE_NAME)?.value || req.headers.get("x-vyrexo-guest-token") || "";
  if (guestCookie) {
    const signedGuest = verifyIdentityToken<SignedGuestPayload>(guestCookie);
    if (signedGuest && signedGuest.kind === "guest") {
      return {
        authenticated: false,
        isGuest: true,
        userId: signedGuest.userId,
        email: normalizeEmail(signedGuest.email),
        displayName: signedGuest.displayName || "Guest User",
        source: "guest_token",
      };
    }
  }

  // 3. Check server-signed local admin pre-auth cookie (only when Supabase Auth isn't configured)
  if (!isSupabaseAuthConfigured()) {
    const localCookie = req.cookies.get(LOCAL_SESSION_COOKIE_NAME)?.value || "";
    if (localCookie) {
      const parsed = verifyIdentityToken<SignedLocalAdminPayload>(localCookie);
      if (parsed && parsed.kind === "local_admin" && isSoleAdminEmail(parsed.email)) {
        return {
          authenticated: true,
          isGuest: false,
          userId: parsed.userId,
          email: SOLE_ADMIN_EMAIL,
          displayName: "Sangini Tripathi",
          source: "local_token",
        };
      }
    }
  }

  return {
    authenticated: false,
    isGuest: true,
    userId: null,
    email: null,
    displayName: "Guest",
    source: "anonymous",
  };
}

export async function logApiUsage(params: {
  userId?: string | null;
  email?: string | null;
  route: string;
  method: string;
  tier: ApiTier;
  provider?: string | null;
  statusCode: number;
  allowed: boolean;
  blockReason?: string | null;
  quotaCost?: number;
  durationMs?: number;
}): Promise<void> {
  try {
    const store = getAccessControlStore();
    await store.appendApiUsageLog({
      userId: params.userId || null,
      email: params.email || null,
      route: params.route,
      method: params.method,
      tier: params.tier,
      provider: params.provider || null,
      statusCode: params.statusCode,
      allowed: params.allowed,
      blockReason: params.blockReason || null,
      quotaCost: params.quotaCost ?? 0,
      durationMs: Math.round(params.durationMs ?? 0),
    });
  } catch {
    // Logging must never crash primary API execution
  }
}

export async function getOrCreateAppUser(identity: CallerIdentity): Promise<AppUserRecord | null> {
  if (!identity.userId || !identity.email) return null;
  const store = getAccessControlStore();
  const existing =
    (await store.getUserByEmail(identity.email)) || (await store.getUserById(identity.userId));
  if (existing) return existing;

  return store.upsertUser({
    id: identity.userId,
    email: identity.email,
    displayName: identity.displayName,
    isGuest: identity.isGuest,
    // New users and guests always start with conversational access only (NONE for build)
    defaultBuildAccessStatus: isSoleAdminEmail(identity.email) ? "APPROVED" : "NONE",
  });
}

export async function buildAccessStateSnapshot(
  req: NextRequest
): Promise<{ identity: CallerIdentity; user: AppUserRecord | null; state: AccessStateSnapshot }> {
  const store = getAccessControlStore();
  const identity = await resolveCallerIdentity(req);
  let user: AppUserRecord | null = null;

  // Also allow resolving active admin session cookie directly when Supabase Auth is absent
  if (!identity.userId && !isSupabaseAuthConfigured()) {
    const rawAdminCookie = req.cookies.get(ADMIN_SESSION_COOKIE_NAME)?.value || "";
    if (rawAdminCookie) {
      const sess = await store.getAdminSession(hashOpaqueToken(rawAdminCookie));
      if (sess && !sess.revokedAt && Date.parse(sess.expiresAt) > Date.now() && Date.parse(sess.idleExpiresAt) > Date.now()) {
        const adminUser = await store.getUserById(sess.userId);
        if (adminUser && isSoleAdminEmail(adminUser.email)) {
          user = adminUser;
        }
      }
    }
  }

  if (!user) {
    user = await getOrCreateAppUser(identity);
  }

  if (!user) {
    return {
      identity,
      user: null,
      state: {
        authenticated: false,
        isGuest: true,
        userId: null,
        email: null,
        displayName: "Guest",
        role: "user",
        isAdmin: false,
        buildAccessStatus: "NONE",
        canBuild: false,
        isExpired: false,
        quotaExhausted: false,
        expiresAt: null,
        apiQuotaLimit: null,
        apiQuotaUsed: 0,
        adminComment: null,
        pendingRequest: null,
        latestRequest: null,
        storageBackend: store.backend,
      },
    };
  }

  const isAdmin = isSoleAdminEmail(user.email) && user.role === "admin";
  const latestRequest = await store.getLatestAccessRequestForUser(user.id);
  const pendingRequest = latestRequest?.status === "PENDING" ? latestRequest : null;
  const isExpired = Boolean(user.expiresAt && Date.parse(user.expiresAt) < Date.now());
  const quotaExhausted = Boolean(
    user.apiQuotaLimit !== null && user.apiQuotaUsed >= user.apiQuotaLimit
  );
  const effectiveStatus = isAdmin
    ? "APPROVED"
    : pendingRequest && user.buildAccessStatus === "NONE"
    ? "PENDING"
    : user.buildAccessStatus;
  const canBuild = isAdmin || (user.buildAccessStatus === "APPROVED" && !isExpired && !quotaExhausted);

  return {
    identity,
    user,
    state: {
      authenticated: identity.authenticated || isAdmin,
      isGuest: !isAdmin && identity.isGuest,
      userId: user.id,
      email: user.email,
      displayName: user.displayName,
      role: isAdmin ? "admin" : "user",
      isAdmin,
      buildAccessStatus: effectiveStatus,
      canBuild,
      isExpired,
      quotaExhausted,
      expiresAt: user.expiresAt,
      apiQuotaLimit: user.apiQuotaLimit,
      apiQuotaUsed: user.apiQuotaUsed,
      adminComment: latestRequest?.adminComment || null,
      pendingRequest,
      latestRequest,
      storageBackend: store.backend,
    },
  };
}

/**
 * Rate-limit check for open conversational / voice routes.
 * Keeps normal chat open for guests and users while preventing floods.
 */
export async function enforceOpenRateLimit(
  req: NextRequest,
  route: string,
  policy: RateLimitPolicy = RATE_POLICIES.chat
): Promise<
  | { allowed: true; identity: CallerIdentity }
  | { allowed: false; response: NextResponse }
> {
  const identity = await resolveCallerIdentity(req);
  const subject = identity.userId || getClientIpPrefix(req);
  const check = checkSlidingRateLimit(subject, policy);
  if (!check.allowed) {
    await logApiUsage({
      userId: identity.userId,
      email: identity.email,
      route,
      method: req.method,
      tier: "chat",
      statusCode: 429,
      allowed: false,
      blockReason: "RATE_LIMITED",
    });
    return {
      allowed: false,
      response: NextResponse.json(
        {
          ok: false,
          code: "RATE_LIMITED",
          error: "Too many requests. Please wait a moment before trying again.",
          retryAfterSec: check.retryAfterSec,
        },
        {
          status: 429,
          headers: { "Retry-After": String(check.retryAfterSec) },
        }
      ),
    };
  }
  return { allowed: true, identity };
}

/**
 * CRITICAL BACKEND ENFORCEMENT FOR PAID BUILD / CLAUDE / EXECUTION APIS.
 * Must be called BEFORE invoking Claude, Chariot coding, autonomous build,
 * workspace execution, browser automation, testing, deploy, or GitHub push.
 */
export async function requireBuildAccess(
  req: NextRequest,
  route: string,
  provider?: string
): Promise<
  | {
      allowed: true;
      user: AppUserRecord;
      identity: CallerIdentity;
      consumeQuota: () => Promise<void>;
    }
  | {
      allowed: false;
      response: NextResponse;
    }
> {
  const startMs = Date.now();
  const store = getAccessControlStore();
  const ipKey = getClientIpPrefix(req);
  const { identity, user, state } = await buildAccessStateSnapshot(req);

  // 1. Check active admin 2FA session cookie directly if Supabase isn't configured
  const rawAdminCookie = req.cookies.get(ADMIN_SESSION_COOKIE_NAME)?.value || "";
  if (rawAdminCookie && !state.isAdmin) {
    const sess = await store.getAdminSession(hashOpaqueToken(rawAdminCookie));
    if (
      sess &&
      !sess.revokedAt &&
      Date.parse(sess.expiresAt) > Date.now() &&
      Date.parse(sess.idleExpiresAt) > Date.now()
    ) {
      const adminUser = await store.getUserById(sess.userId);
      if (adminUser && isSoleAdminEmail(adminUser.email)) {
        return {
          allowed: true,
          user: adminUser,
          identity: {
            authenticated: true,
            isGuest: false,
            userId: adminUser.id,
            email: SOLE_ADMIN_EMAIL,
            displayName: adminUser.displayName,
            source: "local_token",
          },
          consumeQuota: async () => {
            await logApiUsage({
              userId: adminUser.id,
              email: adminUser.email,
              route,
              method: req.method,
              tier: "build",
              provider,
              statusCode: 200,
              allowed: true,
              quotaCost: 0,
              durationMs: Date.now() - startMs,
            });
          },
        };
      }
    }
  }

  // 2. Apply build sliding-window rate limit first
  const rateSubject = user?.id || ipKey;
  const rateCheck = checkSlidingRateLimit(rateSubject, RATE_POLICIES.build);
  if (!rateCheck.allowed) {
    await logApiUsage({
      userId: user?.id,
      email: user?.email,
      route,
      method: req.method,
      tier: "build",
      provider,
      statusCode: 429,
      allowed: false,
      blockReason: "RATE_LIMITED",
      durationMs: Date.now() - startMs,
    });
    const payload: BuildAccessErrorPayload = {
      ok: false,
      code: "RATE_LIMITED",
      error: "Build rate limit exceeded. Please wait before trying again.",
      status: state.buildAccessStatus,
      retryAfterSec: rateCheck.retryAfterSec,
    };
    return {
      allowed: false,
      response: NextResponse.json(payload, {
        status: 429,
        headers: { "Retry-After": String(rateCheck.retryAfterSec) },
      }),
    };
  }

  // 3. Check fresh approval status from DB/store
  if (!user || (!state.isAdmin && user.buildAccessStatus !== "APPROVED")) {
    const reason = !user
      ? "UNAUTHENTICATED_OR_GUEST"
      : `BUILD_STATUS_${user.buildAccessStatus}`;
    await logApiUsage({
      userId: user?.id,
      email: user?.email,
      route,
      method: req.method,
      tier: "build",
      provider,
      statusCode: 403,
      allowed: false,
      blockReason: reason,
      durationMs: Date.now() - startMs,
    });
    const payload: BuildAccessErrorPayload = {
      ok: false,
      code: "BUILD_ACCESS_REQUIRED",
      error:
        state.buildAccessStatus === "PENDING"
          ? "Your Build Access request is pending admin approval. You can keep chatting normally while you wait."
          : state.buildAccessStatus === "REJECTED"
          ? "Your Build Access request was declined. You can continue chatting normally or submit a new request."
          : state.buildAccessStatus === "REVOKED"
          ? "Your Build Access has been revoked by the admin. Normal conversation remains available."
          : "App building and paid coding agents require approval from the admin. You can keep chatting normally anytime.",
      status: state.buildAccessStatus,
      adminComment: state.adminComment,
      expiresAt: state.expiresAt,
      apiQuotaLimit: state.apiQuotaLimit,
      apiQuotaUsed: state.apiQuotaUsed,
    };
    return { allowed: false, response: NextResponse.json(payload, { status: 403 }) };
  }

  // 4. Check expiry
  if (!state.isAdmin && state.isExpired) {
    await logApiUsage({
      userId: user.id,
      email: user.email,
      route,
      method: req.method,
      tier: "build",
      provider,
      statusCode: 403,
      allowed: false,
      blockReason: "BUILD_ACCESS_EXPIRED",
      durationMs: Date.now() - startMs,
    });
    const payload: BuildAccessErrorPayload = {
      ok: false,
      code: "BUILD_ACCESS_REQUIRED",
      error: "Your Build Access approval has expired. Please request renewed access to continue building apps.",
      status: user.buildAccessStatus,
      isExpired: true,
      expiresAt: user.expiresAt,
      apiQuotaLimit: user.apiQuotaLimit,
      apiQuotaUsed: user.apiQuotaUsed,
    };
    return { allowed: false, response: NextResponse.json(payload, { status: 403 }) };
  }

  // 5. Check quota
  if (!state.isAdmin && state.quotaExhausted) {
    await logApiUsage({
      userId: user.id,
      email: user.email,
      route,
      method: req.method,
      tier: "build",
      provider,
      statusCode: 429,
      allowed: false,
      blockReason: "BUILD_QUOTA_EXCEEDED",
      durationMs: Date.now() - startMs,
    });
    const payload: BuildAccessErrorPayload = {
      ok: false,
      code: "BUILD_QUOTA_EXCEEDED",
      error: `You have reached your approved build quota (${user.apiQuotaUsed}/${user.apiQuotaLimit}). Request an increase to keep building.`,
      status: user.buildAccessStatus,
      quotaExhausted: true,
      expiresAt: user.expiresAt,
      apiQuotaLimit: user.apiQuotaLimit,
      apiQuotaUsed: user.apiQuotaUsed,
    };
    return { allowed: false, response: NextResponse.json(payload, { status: 429 }) };
  }

  return {
    allowed: true,
    user,
    identity,
    consumeQuota: async () => {
      if (!state.isAdmin) {
        await store.incrementUserQuotaUsed(user.id, 1);
      }
      await logApiUsage({
        userId: user.id,
        email: user.email,
        route,
        method: req.method,
        tier: "build",
        provider,
        statusCode: 200,
        allowed: true,
        quotaCost: state.isAdmin ? 0 : 1,
        durationMs: Date.now() - startMs,
      });
    },
  };
}

/**
 * Checks whether caller is the SOLE admin identity (sanginitripathi8@gmail.com)
 * prior to TOTP 2FA session issuance.
 */
export async function requireAdminIdentity(
  req: NextRequest
): Promise<
  | { allowed: true; admin: AppUserRecord; identity: CallerIdentity }
  | { allowed: false; response: NextResponse }
> {
  if (!validateCsrfOrigin(req)) {
    return {
      allowed: false,
      response: NextResponse.json(
        { ok: false, error: "Forbidden: invalid request origin." },
        { status: 403 }
      ),
    };
  }

  const identity = await resolveCallerIdentity(req);
  if (!identity.authenticated || !identity.email || !isSoleAdminEmail(identity.email)) {
    return {
      allowed: false,
      response: NextResponse.json(
        {
          ok: false,
          error: isSupabaseAuthConfigured()
            ? `Forbidden: only ${SOLE_ADMIN_EMAIL} may access admin controls.`
            : "Admin sign-in required.",
        },
        { status: identity.authenticated ? 403 : 401 }
      ),
    };
  }

  const store = getAccessControlStore();
  const admin = await store.ensureSoleAdmin(identity.email, identity.userId || undefined);
  return { allowed: true, admin, identity };
}

/**
 * Strict guard for ALL /api/admin/**, /api/config/ai-provider, and /api/security/audit routes.
 * Requires:
 *  - CSRF Origin check on mutations
 *  - Verified sole admin identity (sanginitripathi8@gmail.com)
 *  - Valid, non-revoked 2FA session cookie within 30-minute idle & absolute timeout
 */
export async function requireAdminSession(
  req: NextRequest
): Promise<
  | {
      allowed: true;
      admin: AppUserRecord;
      session: AdminSessionRecord;
      remainingMs: number;
    }
  | { allowed: false; response: NextResponse }
> {
  if (!validateCsrfOrigin(req)) {
    return {
      allowed: false,
      response: NextResponse.json(
        { ok: false, error: "Forbidden: invalid request origin." },
        { status: 403 }
      ),
    };
  }

  const rawCookie = req.cookies.get(ADMIN_SESSION_COOKIE_NAME)?.value || "";
  if (!rawCookie) {
    return {
      allowed: false,
      response: NextResponse.json(
        { ok: false, code: "ADMIN_2FA_REQUIRED", error: "Admin 2FA verification required." },
        { status: 401 }
      ),
    };
  }

  const store = getAccessControlStore();
  const idHash = hashOpaqueToken(rawCookie);
  const session = await store.getAdminSession(idHash);
  const now = Date.now();

  if (
    !session ||
    session.revokedAt ||
    Date.parse(session.expiresAt) <= now ||
    Date.parse(session.idleExpiresAt) <= now
  ) {
    return {
      allowed: false,
      response: NextResponse.json(
        { ok: false, code: "ADMIN_SESSION_EXPIRED", error: "Admin session expired. Please verify 2FA again." },
        { status: 401 }
      ),
    };
  }

  const admin = await store.getUserById(session.userId);
  if (!admin || !isSoleAdminEmail(admin.email) || admin.role !== "admin") {
    await store.revokeAdminSession(idHash);
    return {
      allowed: false,
      response: NextResponse.json(
        { ok: false, error: "Forbidden: admin privileges restricted to sole admin account." },
        { status: 403 }
      ),
    };
  }

  // If Supabase Auth is configured and caller passed a Bearer token, ensure it belongs to sole admin too
  const authHeader = req.headers.get("authorization") || "";
  if (isSupabaseAuthConfigured() && authHeader.toLowerCase().startsWith("bearer ")) {
    const identity = await resolveCallerIdentity(req);
    if (!identity.authenticated || !isSoleAdminEmail(identity.email)) {
      return {
        allowed: false,
        response: NextResponse.json(
          { ok: false, error: "Forbidden: session mismatch." },
          { status: 403 }
        ),
      };
    }
  }

  // Rate limit admin API requests
  const rateCheck = checkSlidingRateLimit(admin.id, RATE_POLICIES.adminApi);
  if (!rateCheck.allowed) {
    return {
      allowed: false,
      response: NextResponse.json(
        { ok: false, error: "Admin API rate limit exceeded." },
        { status: 429, headers: { "Retry-After": String(rateCheck.retryAfterSec) } }
      ),
    };
  }

  // Sliding idle refresh (bounded by absolute 30-minute expiresAt)
  const newIdle = Math.min(Date.parse(session.expiresAt), now + ADMIN_SESSION_TIMEOUT_MS);
  await store.touchAdminSession(
    idHash,
    new Date(now).toISOString(),
    new Date(newIdle).toISOString()
  );

  const remainingMs = Math.max(0, newIdle - now);
  return {
    allowed: true,
    admin,
    session: { ...session, idleExpiresAt: new Date(newIdle).toISOString() },
    remainingMs,
  };
}

/**
 * Helper to check whether the current caller has an active sole-admin 2FA session
 * without failing the request (used by /api/features to gate IN_TESTING flags).
 */
export async function hasActiveAdminSession(req: NextRequest): Promise<boolean> {
  const result = await requireAdminSession(req);
  return result.allowed;
}

export function getStorageModeLabel(): "supabase" | "json" {
  return isSupabaseAdminConfigured() ? "supabase" : "json";
}
