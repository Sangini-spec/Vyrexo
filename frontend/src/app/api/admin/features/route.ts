import { NextRequest, NextResponse } from "next/server";
import { getClientIpPrefix, requireAdminSession } from "@/lib/access-control/guard";
import { getAccessControlStore } from "@/lib/access-control/store";

export const dynamic = "force-dynamic";

function sanitizeSnapshot(input: unknown): Record<string, unknown> | null {
  if (!input) return null;
  if (typeof input === "object" && !Array.isArray(input)) {
    return input as Record<string, unknown>;
  }
  if (typeof input === "string" && input.trim()) {
    try {
      const parsed = JSON.parse(input);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

export async function GET(req: NextRequest) {
  const sess = await requireAdminSession(req);
  if (!sess.allowed) return sess.response;
  const store = getAccessControlStore();
  const flags = await store.listFeatureFlags(true);
  return NextResponse.json({ ok: true, features: flags });
}

export async function POST(req: NextRequest) {
  const sess = await requireAdminSession(req);
  if (!sess.allowed) return sess.response;
  try {
    const body = await req.json().catch(() => ({}));
    const key = typeof body.key === "string" ? body.key.trim() : "";
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const description = typeof body.description === "string" ? body.description.trim() : "";
    if (!key || !name) {
      return NextResponse.json(
        { ok: false, error: "Feature key and name are required." },
        { status: 400 }
      );
    }

    const store = getAccessControlStore();
    const created = await store.createFeatureFlag({
      key,
      name,
      description,
      beforePreviewUrl: typeof body.beforePreviewUrl === "string" ? body.beforePreviewUrl.trim() || null : null,
      afterPreviewUrl: typeof body.afterPreviewUrl === "string" ? body.afterPreviewUrl.trim() || null : null,
      beforeSummary: typeof body.beforeSummary === "string" ? body.beforeSummary.trim() : "",
      afterSummary: typeof body.afterSummary === "string" ? body.afterSummary.trim() : "",
      beforeSnapshotJson: sanitizeSnapshot(body.beforeSnapshotJson),
      afterSnapshotJson: sanitizeSnapshot(body.afterSnapshotJson),
      actorEmail: sess.admin.email,
    });

    await store.appendAuditLog({
      actorId: sess.admin.id,
      actorEmail: sess.admin.email,
      action: "FEATURE_FLAG_CREATED",
      targetType: "feature_flag",
      targetId: created.id,
      beforeState: null,
      afterState: { key: created.key, status: created.status, version: created.version },
      comment: `Created feature flag "${created.name}" in IN_TESTING`,
      ipPrefix: getClientIpPrefix(req),
    });

    return NextResponse.json({ ok: true, feature: created }, { status: 201 });
  } catch (err: unknown) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to create feature flag." },
      { status: 400 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const sess = await requireAdminSession(req);
  if (!sess.allowed) return sess.response;
  try {
    const body = await req.json().catch(() => ({}));
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) {
      return NextResponse.json({ ok: false, error: "Feature flag id is required." }, { status: 400 });
    }
    const store = getAccessControlStore();
    const before = await store.getFeatureFlagById(id);
    if (!before) {
      return NextResponse.json({ ok: false, error: "Feature flag not found." }, { status: 404 });
    }

    const updated = await store.updateFeatureFlag({
      id,
      name: typeof body.name === "string" ? body.name : undefined,
      description: typeof body.description === "string" ? body.description : undefined,
      beforePreviewUrl:
        body.beforePreviewUrl !== undefined
          ? (typeof body.beforePreviewUrl === "string" ? body.beforePreviewUrl.trim() || null : null)
          : undefined,
      afterPreviewUrl:
        body.afterPreviewUrl !== undefined
          ? (typeof body.afterPreviewUrl === "string" ? body.afterPreviewUrl.trim() || null : null)
          : undefined,
      beforeSummary: typeof body.beforeSummary === "string" ? body.beforeSummary : undefined,
      afterSummary: typeof body.afterSummary === "string" ? body.afterSummary : undefined,
      beforeSnapshotJson:
        body.beforeSnapshotJson !== undefined ? sanitizeSnapshot(body.beforeSnapshotJson) : undefined,
      afterSnapshotJson:
        body.afterSnapshotJson !== undefined ? sanitizeSnapshot(body.afterSnapshotJson) : undefined,
      actorEmail: sess.admin.email,
    });

    if (updated) {
      await store.appendAuditLog({
        actorId: sess.admin.id,
        actorEmail: sess.admin.email,
        action: "FEATURE_FLAG_UPDATED",
        targetType: "feature_flag",
        targetId: updated.id,
        beforeState: { version: before.version, status: before.status, name: before.name },
        afterState: { version: updated.version, status: updated.status, name: updated.name },
        comment: "Updated feature flag metadata / before-after comparison",
        ipPrefix: getClientIpPrefix(req),
      });
    }

    return NextResponse.json({ ok: true, feature: updated });
  } catch (err: unknown) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to update feature flag." },
      { status: 400 }
    );
  }
}
