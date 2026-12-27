import { NextRequest, NextResponse } from "next/server";
import { getClientIpPrefix, requireAdminSession } from "@/lib/access-control/guard";
import { getAccessControlStore } from "@/lib/access-control/store";
import { isSoleAdminEmail } from "@/lib/access-control/types";

export const dynamic = "force-dynamic";

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const sess = await requireAdminSession(req);
  if (!sess.allowed) return sess.response;

  try {
    const { id } = await context.params;
    const body = await req.json().catch(() => ({}));
    const decision = String(body.decision || "").trim().toUpperCase();
    const comment = typeof body.comment === "string" ? body.comment.trim() : "";

    let expiresAt: string | null | undefined = undefined;
    if (body.expiresAt === null || body.expiresAt === "") {
      expiresAt = null;
    } else if (typeof body.expiresAt === "string") {
      const parsed = Date.parse(body.expiresAt);
      if (Number.isNaN(parsed)) {
        return NextResponse.json({ ok: false, error: "Invalid expiry date." }, { status: 400 });
      }
      expiresAt = new Date(parsed).toISOString();
    }

    let apiQuotaLimit: number | null | undefined = undefined;
    if (body.apiQuotaLimit === null || body.apiQuotaLimit === "") {
      apiQuotaLimit = null;
    } else if (body.apiQuotaLimit !== undefined) {
      const num = Number(body.apiQuotaLimit);
      if (!Number.isFinite(num) || num < 0 || !Number.isInteger(num)) {
        return NextResponse.json(
          { ok: false, error: "API quota limit must be a non-negative integer or blank for unlimited." },
          { status: 400 }
        );
      }
      apiQuotaLimit = num;
    }

    const resetQuotaUsed = Boolean(body.resetQuotaUsed);

    const store = getAccessControlStore();
    // Support passing either a request id or a user id for direct revoke/update
    const requestRecord = await store.getAccessRequestById(id);
    const userId = requestRecord ? requestRecord.userId : id;
    const targetUser = await store.getUserById(userId);
    if (!targetUser) {
      return NextResponse.json({ ok: false, error: "User or access request not found." }, { status: 404 });
    }
    if (isSoleAdminEmail(targetUser.email) && (decision === "REJECT" || decision === "REVOKE")) {
      return NextResponse.json(
        { ok: false, error: "Cannot revoke or reject the sole admin account." },
        { status: 400 }
      );
    }

    const beforeState = {
      buildAccessStatus: targetUser.buildAccessStatus,
      expiresAt: targetUser.expiresAt,
      apiQuotaLimit: targetUser.apiQuotaLimit,
      apiQuotaUsed: targetUser.apiQuotaUsed,
    };

    let actionName = "BUILD_ACCESS_UPDATED";
    let updatedUser = targetUser;

    if (decision === "APPROVE") {
      updatedUser = await store.updateUserBuildAccess({
        userId: targetUser.id,
        buildAccessStatus: "APPROVED",
        approvedBy: sess.admin.email,
        expiresAt,
        apiQuotaLimit,
        resetQuotaUsed,
      });
      if (requestRecord) {
        await store.updateAccessRequestDecision({
          id: requestRecord.id,
          status: "APPROVED",
          adminComment: comment || null,
          reviewedBy: sess.admin.email,
        });
      }
      actionName = "BUILD_ACCESS_APPROVED";
    } else if (decision === "REJECT") {
      updatedUser = await store.updateUserBuildAccess({
        userId: targetUser.id,
        buildAccessStatus: "REJECTED",
        approvedBy: sess.admin.email,
      });
      if (requestRecord) {
        await store.updateAccessRequestDecision({
          id: requestRecord.id,
          status: "REJECTED",
          adminComment: comment || null,
          reviewedBy: sess.admin.email,
        });
      }
      actionName = "BUILD_ACCESS_REJECTED";
    } else if (decision === "REVOKE") {
      updatedUser = await store.updateUserBuildAccess({
        userId: targetUser.id,
        buildAccessStatus: "REVOKED",
        approvedBy: sess.admin.email,
      });
      if (requestRecord) {
        await store.updateAccessRequestDecision({
          id: requestRecord.id,
          status: "REVOKED",
          adminComment: comment || null,
          reviewedBy: sess.admin.email,
        });
      }
      actionName = "BUILD_ACCESS_REVOKED";
    } else if (decision === "UPDATE_LIMITS") {
      updatedUser = await store.updateUserBuildAccess({
        userId: targetUser.id,
        buildAccessStatus: targetUser.buildAccessStatus,
        approvedBy: sess.admin.email,
        expiresAt,
        apiQuotaLimit,
        resetQuotaUsed,
      });
      actionName = "BUILD_ACCESS_LIMITS_UPDATED";
    } else {
      return NextResponse.json(
        { ok: false, error: "Unsupported decision. Use APPROVE, REJECT, REVOKE, or UPDATE_LIMITS." },
        { status: 400 }
      );
    }

    await store.appendAuditLog({
      actorId: sess.admin.id,
      actorEmail: sess.admin.email,
      action: actionName,
      targetType: "app_user",
      targetId: targetUser.id,
      beforeState,
      afterState: {
        email: updatedUser.email,
        buildAccessStatus: updatedUser.buildAccessStatus,
        expiresAt: updatedUser.expiresAt,
        apiQuotaLimit: updatedUser.apiQuotaLimit,
        apiQuotaUsed: updatedUser.apiQuotaUsed,
      },
      comment: comment || `${actionName} for ${updatedUser.email}`,
      ipPrefix: getClientIpPrefix(req),
    });

    return NextResponse.json({
      ok: true,
      user: updatedUser,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to update build access." },
      { status: 500 }
    );
  }
}
