import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import {
  GUEST_TOKEN_COOKIE_NAME,
  isSoleAdminEmail,
  normalizeEmail,
} from "@/lib/access-control/types";
import {
  buildCookieOptions,
  getClientIpPrefix,
  resolveCallerIdentity,
} from "@/lib/access-control/guard";
import { getAccessControlStore } from "@/lib/access-control/store";
import { checkSlidingRateLimit, RATE_POLICIES } from "@/lib/access-control/rate-limit";
import { signIdentityToken } from "@/lib/access-control/totp";

export const dynamic = "force-dynamic";

const GUEST_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

export async function POST(req: NextRequest) {
  try {
    const ipPrefix = getClientIpPrefix(req);
    const rateCheck = checkSlidingRateLimit(ipPrefix, RATE_POLICIES.accessRequest);
    if (!rateCheck.allowed) {
      return NextResponse.json(
        { ok: false, error: "Too many access requests. Please wait a minute before trying again." },
        { status: 429, headers: { "Retry-After": String(rateCheck.retryAfterSec) } }
      );
    }

    const body = await req.json().catch(() => ({}));
    const rawReason = typeof body.reason === "string" ? body.reason.trim() : "";
    const reason = rawReason.slice(0, 600);
    const requestedEmail = normalizeEmail(body.email);
    const requestedName = typeof body.displayName === "string" ? body.displayName.trim().slice(0, 80) : "";

    const identity = await resolveCallerIdentity(req);
    const store = getAccessControlStore();

    let userId = identity.userId;
    let email = identity.email;
    let displayName = identity.displayName;
    let isGuest = identity.isGuest;
    let issuedGuestToken: string | null = null;

    if (!identity.authenticated) {
      const guestEmail = email || requestedEmail;
      if (!guestEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(guestEmail)) {
        return NextResponse.json(
          { ok: false, error: "Please enter a valid email address so the admin can review your request." },
          { status: 400 }
        );
      }
      if (isSoleAdminEmail(guestEmail)) {
        return NextResponse.json(
          {
            ok: false,
            error: "Please sign in with the admin account rather than submitting a guest request for the admin email.",
          },
          { status: 403 }
        );
      }
      isGuest = true;
      email = guestEmail;
      displayName = requestedName || displayName || guestEmail.split("@")[0];
      userId = `guest_${crypto.createHash("sha256").update(guestEmail).digest("hex").slice(0, 16)}`;

      issuedGuestToken = signIdentityToken(
        { kind: "guest", userId, email, displayName },
        GUEST_TOKEN_TTL_MS
      );
    }

    if (!userId || !email) {
      return NextResponse.json({ ok: false, error: "Could not resolve caller identity." }, { status: 400 });
    }

    // Ensure user exists in store (always role = 'user' for non-admin)
    const user = await store.upsertUser({
      id: userId,
      email,
      displayName,
      isGuest,
      defaultBuildAccessStatus: isSoleAdminEmail(email) ? "APPROVED" : "PENDING",
    });

    if (isSoleAdminEmail(user.email)) {
      return NextResponse.json({
        ok: true,
        alreadyApproved: true,
        buildAccessStatus: "APPROVED",
        message: "Admin account already has full build access.",
      });
    }

    const requestRecord = await store.createAccessRequest({
      userId: user.id,
      email: user.email,
      displayName: user.displayName || displayName,
      isGuest,
      reason: reason || "Requesting access to build applications with Vyrexo.",
    });

    // Mark user build status as PENDING unless currently active/approved
    const isExpired = Boolean(user.expiresAt && Date.parse(user.expiresAt) < Date.now());
    const quotaExhausted = Boolean(
      user.apiQuotaLimit !== null && user.apiQuotaUsed >= user.apiQuotaLimit
    );
    if (user.buildAccessStatus !== "APPROVED" || isExpired || quotaExhausted) {
      await store.updateUserBuildAccess({
        userId: user.id,
        buildAccessStatus: "PENDING",
        approvedBy: user.approvedBy || "system",
      });
    }

    await store.appendAuditLog({
      actorId: user.id,
      actorEmail: user.email,
      action: "BUILD_ACCESS_REQUESTED",
      targetType: "access_request",
      targetId: requestRecord.id,
      beforeState: { buildAccessStatus: user.buildAccessStatus },
      afterState: { status: requestRecord.status, isGuest },
      comment: requestRecord.reason,
      ipPrefix,
    });

    const response = NextResponse.json({
      ok: true,
      request: requestRecord,
      buildAccessStatus: "PENDING",
      guestToken: issuedGuestToken,
      message:
        "Build Access request submitted. You can continue normal conversation with Rex while waiting for approval.",
    });

    if (issuedGuestToken) {
      response.cookies.set(
        GUEST_TOKEN_COOKIE_NAME,
        issuedGuestToken,
        buildCookieOptions(req, Math.floor(GUEST_TOKEN_TTL_MS / 1000))
      );
    }

    return response;
  } catch (err: unknown) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to submit access request." },
      { status: 500 }
    );
  }
}
