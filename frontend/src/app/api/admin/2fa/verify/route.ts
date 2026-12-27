import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_SESSION_COOKIE_NAME,
  ADMIN_SESSION_TIMEOUT_MS,
} from "@/lib/access-control/types";
import {
  buildCookieOptions,
  getClientIpPrefix,
  requireAdminIdentity,
} from "@/lib/access-control/guard";
import { getAccessControlStore } from "@/lib/access-control/store";
import {
  check2faLockout,
  checkSlidingRateLimit,
  clear2faFailures,
  RATE_POLICIES,
  record2faFailure,
} from "@/lib/access-control/rate-limit";
import {
  decryptSecret,
  generateOpaqueToken,
  hashOpaqueToken,
  verifyAndConsumeRecoveryCode,
  verifyTotpCode,
} from "@/lib/access-control/totp";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const idCheck = await requireAdminIdentity(req);
    if (!idCheck.allowed) return idCheck.response;

    const ipPrefix = getClientIpPrefix(req);
    const lockoutKey = `${idCheck.admin.id}:${ipPrefix}`;
    const lockout = check2faLockout(lockoutKey);
    if (lockout.locked) {
      return NextResponse.json(
        {
          ok: false,
          error: `Too many failed 2FA attempts. Try again in ${Math.ceil(lockout.retryAfterSec / 60)} minute(s).`,
          retryAfterSec: lockout.retryAfterSec,
        },
        { status: 429, headers: { "Retry-After": String(lockout.retryAfterSec) } }
      );
    }

    const rateCheck = checkSlidingRateLimit(lockoutKey, RATE_POLICIES.admin2fa);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { ok: false, error: "Too many verification attempts. Please wait a moment." },
        { status: 429, headers: { "Retry-After": String(rateCheck.retryAfterSec) } }
      );
    }

    const body = await req.json().catch(() => ({}));
    const code = typeof body.code === "string" ? body.code.trim() : "";
    const isRecovery = Boolean(body.useRecoveryCode);

    const store = getAccessControlStore();
    const totp = await store.getAdminTotp(idCheck.admin.id);
    if (!totp) {
      return NextResponse.json(
        { ok: false, error: "2FA setup has not been started yet." },
        { status: 400 }
      );
    }

    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    let methodUsed: "totp" | "recovery_code" = "totp";

    if (isRecovery) {
      if (!totp.isEnabled) {
        return NextResponse.json(
          { ok: false, error: "Complete initial authenticator verification before using a recovery code." },
          { status: 400 }
        );
      }
      const res = verifyAndConsumeRecoveryCode(code, totp.recoveryCodeHashes);
      if (!res.valid) {
        const fail = record2faFailure(lockoutKey);
        await store.appendAuditLog({
          actorId: idCheck.admin.id,
          actorEmail: idCheck.admin.email,
          action: "ADMIN_2FA_FAILED",
          targetType: "admin_totp",
          targetId: idCheck.admin.id,
          beforeState: null,
          afterState: { method: "recovery_code", locked: fail.locked },
          comment: "Invalid recovery code",
          ipPrefix,
        });
        return NextResponse.json(
          {
            ok: false,
            error: fail.locked
              ? "Too many invalid attempts. Admin verification is locked for 10 minutes."
              : `Invalid recovery code (${fail.attemptsLeft} attempts left).`,
          },
          { status: 401 }
        );
      }
      methodUsed = "recovery_code";
      await store.saveAdminTotp({
        ...totp,
        recoveryCodeHashes: res.remainingHashes,
        updatedAt: nowIso,
      });
    } else {
      let secret: string;
      try {
        secret = decryptSecret(totp.secretEncrypted);
      } catch {
        return NextResponse.json(
          {
            ok: false,
            code: "TOTP_KEY_MISMATCH",
            error:
              "Your stored authenticator secret could not be decrypted because the server encryption key changed. Please reset 2FA enrollment and re-scan the QR code.",
          },
          { status: 409 }
        );
      }
      const res = verifyTotpCode(secret, code, totp.lastUsedStep, now);
      if (!res.valid || res.matchedStep === null) {
        const fail = record2faFailure(lockoutKey);
        await store.appendAuditLog({
          actorId: idCheck.admin.id,
          actorEmail: idCheck.admin.email,
          action: "ADMIN_2FA_FAILED",
          targetType: "admin_totp",
          targetId: idCheck.admin.id,
          beforeState: null,
          afterState: { method: "totp", locked: fail.locked },
          comment: res.reason || "Invalid TOTP code",
          ipPrefix,
        });
        return NextResponse.json(
          {
            ok: false,
            error: fail.locked
              ? "Too many invalid attempts. Admin verification is locked for 10 minutes."
              : `${res.reason || "Invalid code"} (${fail.attemptsLeft} attempts left).`,
          },
          { status: 401 }
        );
      }
      const wasEnabled = totp.isEnabled;
      await store.saveAdminTotp({
        ...totp,
        isEnabled: true,
        lastUsedStep: res.matchedStep,
        enrolledAt: totp.enrolledAt || nowIso,
        updatedAt: nowIso,
      });
      if (!wasEnabled) {
        await store.appendAuditLog({
          actorId: idCheck.admin.id,
          actorEmail: idCheck.admin.email,
          action: "ADMIN_2FA_ENROLLED",
          targetType: "admin_totp",
          targetId: idCheck.admin.id,
          beforeState: { isEnabled: false },
          afterState: { isEnabled: true },
          comment: "Completed initial TOTP authenticator enrollment",
          ipPrefix,
        });
      }
    }

    clear2faFailures(lockoutKey);

    // Issue opaque 30-minute admin session (only SHA-256 hash stored server-side)
    const rawToken = generateOpaqueToken();
    const idHash = hashOpaqueToken(rawToken);
    const expiresAt = new Date(now + ADMIN_SESSION_TIMEOUT_MS).toISOString();

    await store.createAdminSession({
      id: idHash,
      userId: idCheck.admin.id,
      createdAt: nowIso,
      lastActiveAt: nowIso,
      expiresAt,
      idleExpiresAt: expiresAt,
      revokedAt: null,
      ipPrefix,
      userAgent: (req.headers.get("user-agent") || "").slice(0, 200) || null,
    });

    await store.appendAuditLog({
      actorId: idCheck.admin.id,
      actorEmail: idCheck.admin.email,
      action: "ADMIN_SESSION_STARTED",
      targetType: "admin_session",
      targetId: idHash.slice(0, 12),
      beforeState: null,
      afterState: { methodUsed, expiresAt },
      comment: "Admin passed 2FA verification (30-min timeout)",
      ipPrefix,
    });

    const response = NextResponse.json({
      ok: true,
      sessionActive: true,
      expiresAt,
      idleExpiresAt: expiresAt,
      remainingMs: ADMIN_SESSION_TIMEOUT_MS,
      methodUsed,
    });
    response.cookies.set(
      ADMIN_SESSION_COOKIE_NAME,
      rawToken,
      buildCookieOptions(req, Math.floor(ADMIN_SESSION_TIMEOUT_MS / 1000))
    );
    return response;
  } catch (err: unknown) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to verify 2FA code." },
      { status: 500 }
    );
  }
}
