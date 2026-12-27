import { NextRequest, NextResponse } from "next/server";
import { hasActiveAdminSession } from "@/lib/access-control/guard";
import { getAccessControlStore } from "@/lib/access-control/store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const isAdminVerified = await hasActiveAdminSession(req);
    const store = getAccessControlStore();
    // IN_TESTING / REJECTED flags are NEVER exposed to non-admin or unverified callers
    const flags = await store.listFeatureFlags(isAdminVerified);

    return NextResponse.json({
      ok: true,
      testModeVisible: isAdminVerified,
      features: flags.map((f) => ({
        id: f.id,
        key: f.key,
        name: f.name,
        description: f.description,
        status: f.status,
        version: f.version,
        beforeSummary: isAdminVerified ? f.beforeSummary : undefined,
        afterSummary: isAdminVerified ? f.afterSummary : undefined,
        updatedAt: f.updatedAt,
      })),
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to load feature flags." },
      { status: 500 }
    );
  }
}
