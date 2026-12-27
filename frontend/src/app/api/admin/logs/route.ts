import { NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/lib/access-control/guard";
import { getAccessControlStore } from "@/lib/access-control/store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sess = await requireAdminSession(req);
  if (!sess.allowed) return sess.response;

  const url = new URL(req.url);
  const type = (url.searchParams.get("type") || "audit").toLowerCase();
  const limit = Number(url.searchParams.get("limit") || 150);
  const filter = url.searchParams.get("filter") || "";
  const store = getAccessControlStore();

  if (type === "usage") {
    const usageLogs = await store.listApiUsageLogs(limit, filter);
    return NextResponse.json({ ok: true, usageLogs });
  }

  const auditLogs = await store.listAuditLogs(limit, filter);
  return NextResponse.json({ ok: true, auditLogs });
}
