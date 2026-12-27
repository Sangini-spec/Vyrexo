import { NextRequest, NextResponse } from "next/server";
import { buildAccessStateSnapshot } from "@/lib/access-control/guard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const { state } = await buildAccessStateSnapshot(req);
    return NextResponse.json({
      ok: true,
      ...state,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to load access status." },
      { status: 500 }
    );
  }
}
