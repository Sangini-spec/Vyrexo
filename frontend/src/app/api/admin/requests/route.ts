import { NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/lib/access-control/guard";
import { getAccessControlStore } from "@/lib/access-control/store";
import type { AccessRequestStatus } from "@/lib/access-control/types";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sess = await requireAdminSession(req);
  if (!sess.allowed) return sess.response;

  const url = new URL(req.url);
  const statusParam = (url.searchParams.get("status") || "ALL").toUpperCase();
  const validStatuses = new Set(["ALL", "PENDING", "APPROVED", "REJECTED", "REVOKED"]);
  const filter = (validStatuses.has(statusParam) ? statusParam : "ALL") as
    | AccessRequestStatus
    | "ALL";

  const store = getAccessControlStore();
  const [requests, pendingCount, users] = await Promise.all([
    store.listAccessRequests(filter),
    store.countPendingAccessRequests(),
    store.listUsers(),
  ]);

  return NextResponse.json({
    ok: true,
    pendingCount,
    requests,
    users,
  });
}
