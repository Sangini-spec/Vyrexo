import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SESSION_TIMEOUT_MS,
  LOCAL_SESSION_COOKIE_NAME,
  SOLE_ADMIN_EMAIL,
  isSoleAdminEmail,
  normalizeEmail,
} from "@/lib/access-control/types";
import {
  buildCookieOptions,
  getClientIpPrefix,
  isSupabaseAuthConfigured,
  requireAdminSession,
  resolveCallerIdentity,
  validateCsrfOrigin,
} from "@/lib/access-control/guard";
import { getAccessControlStore } from "@/lib/access-control/store";
import { hashOpaqueToken, signIdentityToken } from "@/lib/access-control/totp";
import { checkSlidingRateLimit, RATE_POLICIES } from "@/lib/access-control/rate-limit";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const store = getAccessControlStore();
    const supabaseAuthActive = isSupabaseAuthConfigured();
    const identity = await resolveCallerIdentity(req);
    const sessionResult = await requireAdminSession(req);

    if (sessionResult.allowed) {
      const totp = await store.getAdminTotp(sessionResult.admin.id);
      const pendingCount = await store.countPendingAccessRequests();
      const activeSessions = await store.listActiveAdminSessions(sessionResult.admin.id);
      return NextResponse.json({
        ok: true,
        authenticated: true,
        supabaseAuthActive,
        soleAdminEmail: SOLE_ADMIN_EMAIL,
        isSoleAdminIdentity: true,
        totpEnrolled: Boolean(totp?.isEnabled),
        recoveryCodesRemaining: totp?.recoveryCodeHashes?.length ?? 0,
        sessionActive: true,
        expiresAt: sessionResult.session.expiresAt,
        idleExpiresAt: sessionResult.session.idleExpiresAt,
        remainingMs: sessionResult.remainingMs,
        pendingRequestsCount: pendingCount,
        activeSessionsCount: activeSessions.length,
        storageBackend: store.backend,
      });
    }

    const isSoleIdentity =
      identity.authenticated && isSoleAdminEmail(identity.email);
    let totpEnrolled = false;
    if (isSoleIdentity && identity.email) {
      const admin = await store.ensureSoleAdmin(identity.email, identity.userId || undefined);
      const totp = await store.getAdminTotp(admin.id);
      totpEnrolled = Boolean(totp?.isEnabled);
    }

    return NextResponse.json({
      ok: true,
      authenticated: identity.authenticated,
      email: identity.email,
      supabaseAuthActive,
      soleAdminEmail: SOLE_ADMIN_EMAIL,
      isSoleAdminIdentity: isSoleIdentity,
      totpEnrolled,
      sessionActive: false,
      remainingMs: 0,
      storageBackend: store.backend,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to check admin session." },
      { status: 500 }
    );
  }
}

/**
 * Local-mode pre-auth step ONLY when Supabase Auth is not configured.
 * Strictly accepts ONLY sanginitripathi8@gmail.com; if ADMIN_PASSCODE is set in env,
 * verifies it before proceeding to TOTP 2FA.
 */
export async function POST(req: NextRequest) {
  if (!validateCsrfOrigin(req)) {
    return NextResponse.json({ ok: false, error: "Forbidden: invalid origin." }, { status: 403 });
  }
  if (isSupabaseAuthConfigured()) {
    return NextResponse.json(
      { ok: false, error: "Please sign in via Supabase Auth as the admin account." },
      { status: 400 }
    );
  }

  const ipPrefix = getClientIpPrefix(req);
  const rateCheck = checkSlidingRateLimit(ipPrefix, RATE_POLICIES.admin2fa);
  if (!rateCheck.allowed) {
    return NextResponse.json(
      { ok: false, error: "Too many attempts. Please wait before trying again." },
      { status: 429, headers: { "Retry-After": String(rateCheck.retryAfterSec) } }
    );
  }

  const body = await req.json().catch(() => ({}));
  const email = normalizeEmail(body.email);
  const passcode = typeof body.passcode === "string" ? body.passcode.trim() : "";
  const store = getAccessControlStore();

  if (!isSoleAdminEmail(email)) {
    await store.appendAuditLog({
      actorId: null,
      actorEmail: email || "unknown",
      action: "ADMIN_ACCESS_DENIED",
      targetType: "admin_auth",
      targetId: null,
      beforeState: null,
      afterState: null,
      comment: "Non-admin email attempted to access /admin",
      ipPrefix,
    });
    return NextResponse.json(
      { ok: false, error: `Access denied. Only ${SOLE_ADMIN_EMAIL} is authorized as admin.` },
      { status: 403 }
    );
  }

  const configuredPasscode = (process.env.ADMIN_PASSCODE || "").trim();
  if (configuredPasscode && passcode !== configuredPasscode) {
    await store.appendAuditLog({
      actorId: null,
      actorEmail: SOLE_ADMIN_EMAIL,
      action: "ADMIN_PASSCODE_FAILED",
      targetType: "admin_auth",
      targetId: null,
      beforeState: null,
      afterState: null,
      comment: "Invalid admin passcode entered",
      ipPrefix,
    });
    return NextResponse.json({ ok: false, error: "Invalid admin passcode." }, { status: 401 });
  }

  const admin = await store.ensureSoleAdmin(SOLE_ADMIN_EMAIL);
  const totp = await store.getAdminTotp(admin.id);
  const localToken = signIdentityToken(
    { kind: "local_admin", userId: admin.id, email: SOLE_ADMIN_EMAIL },
    ADMIN_SESSION_TIMEOUT_MS
  );

  const response = NextResponse.json({
    ok: true,
    isSoleAdminIdentity: true,
    totpEnrolled: Boolean(totp?.isEnabled),
    email: SOLE_ADMIN_EMAIL,
  });
  response.cookies.set(
    LOCAL_SESSION_COOKIE_NAME,
    localToken,
    buildCookieOptions(req, Math.floor(ADMIN_SESSION_TIMEOUT_MS / 1000))
  );
  return response;
}

export async function DELETE(req: NextRequest) {
  if (!validateCsrfOrigin(req)) {
    return NextResponse.json({ ok: false, error: "Forbidden: invalid origin." }, { status: 403 });
  }

  const url = new URL(req.url);
  const revokeAll = url.searchParams.get("all") === "true";
  const store = getAccessControlStore();
  const ipPrefix = getClientIpPrefix(req);
  const rawCookie = req.cookies.get(ADMIN_SESSION_COOKIE_NAME)?.value || "";

  if (revokeAll) {
    const check = await requireAdminSession(req);
    if (!check.allowed) return check.response;
    const count = await store.revokeAllAdminSessions(check.admin.id);
    await store.appendAuditLog({
      actorId: check.admin.id,
      actorEmail: check.admin.email,
      action: "ADMIN_SESSIONS_REVOKED_ALL",
      targetType: "admin_session",
      targetId: check.admin.id,
      beforeState: null,
      afterState: { revokedCount: count },
      comment: "Admin manually revoked all active admin sessions",
      ipPrefix,
    });
  } else if (rawCookie) {
    const idHash = hashOpaqueToken(rawCookie);
    const existing = await store.getAdminSession(idHash);
    await store.revokeAdminSession(idHash);
    if (existing) {
      await store.appendAuditLog({
        actorId: existing.userId,
        actorEmail: SOLE_ADMIN_EMAIL,
        action: "ADMIN_SESSION_LOCKED",
        targetType: "admin_session",
        targetId: idHash.slice(0, 12),
        beforeState: null,
        afterState: { revoked: true },
        comment: "Admin locked session",
        ipPrefix,
      });
    }
  }

  const response = NextResponse.json({ ok: true, locked: true });
  response.cookies.set(ADMIN_SESSION_COOKIE_NAME, "", buildCookieOptions(req, 0));
  response.cookies.set(LOCAL_SESSION_COOKIE_NAME, "", buildCookieOptions(req, 0));
  return response;
}
