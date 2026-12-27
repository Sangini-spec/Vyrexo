import { NextRequest, NextResponse } from "next/server";
import { getClientIpPrefix, requireAdminSession } from "@/lib/access-control/guard";
import { getAccessControlStore } from "@/lib/access-control/store";
import type { FeatureFlagStatus } from "@/lib/access-control/types";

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

    const store = getAccessControlStore();
    const existing = await store.getFeatureFlagById(id);
    if (!existing) {
      return NextResponse.json({ ok: false, error: "Feature flag not found." }, { status: 404 });
    }

    let nextStatus: FeatureFlagStatus;
    let actionName: string;
    let isRollback = false;

    if (decision === "APPROVE" || decision === "LIVE") {
      nextStatus = "LIVE";
      actionName = "FEATURE_FLAG_APPROVED";
    } else if (decision === "REJECT") {
      if (!comment) {
        return NextResponse.json(
          { ok: false, error: "A comment is required when rejecting a feature flag." },
          { status: 400 }
        );
      }
      nextStatus = "REJECTED";
      actionName = "FEATURE_FLAG_REJECTED";
    } else if (decision === "ROLLBACK" || decision === "IN_TESTING") {
      nextStatus = "IN_TESTING";
      actionName = "FEATURE_FLAG_ROLLED_BACK";
      isRollback = true;
    } else {
      return NextResponse.json(
        { ok: false, error: "Unsupported decision. Use APPROVE, REJECT, or ROLLBACK." },
        { status: 400 }
      );
    }

    const updated = await store.decideFeatureFlag({
      id,
      status: nextStatus,
      adminComment: comment || null,
      actorEmail: sess.admin.email,
      isRollback,
    });

    await store.appendAuditLog({
      actorId: sess.admin.id,
      actorEmail: sess.admin.email,
      action: actionName,
      targetType: "feature_flag",
      targetId: id,
      beforeState: { key: existing.key, status: existing.status, version: existing.version },
      afterState: { key: existing.key, status: nextStatus, version: updated?.version },
      comment: comment || `${actionName} by sole admin`,
      ipPrefix: getClientIpPrefix(req),
    });

    return NextResponse.json({
      ok: true,
      feature: updated,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to apply feature decision." },
      { status: 500 }
    );
  }
}
