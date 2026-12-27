import { NextRequest, NextResponse } from "next/server";
import QRCode from "qrcode";
import {
  getClientIpPrefix,
  requireAdminIdentity,
  requireAdminSession,
} from "@/lib/access-control/guard";
import { getAccessControlStore } from "@/lib/access-control/store";
import {
  buildOtpAuthUri,
  encryptSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  verifyTotpCode,
  decryptSecret,
} from "@/lib/access-control/totp";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action === "regenerate_recovery" ? "regenerate_recovery" : "setup";
    const store = getAccessControlStore();
    const ipPrefix = getClientIpPrefix(req);

    // Regenerating recovery codes requires an active 2FA session + current TOTP verification
    if (action === "regenerate_recovery") {
      const sess = await requireAdminSession(req);
      if (!sess.allowed) return sess.response;
      const existing = await store.getAdminTotp(sess.admin.id);
      if (!existing?.isEnabled) {
        return NextResponse.json({ ok: false, error: "2FA is not enrolled yet." }, { status: 400 });
      }
      const code = typeof body.code === "string" ? body.code : "";
      const secret = decryptSecret(existing.secretEncrypted);
      const check = verifyTotpCode(secret, code, existing.lastUsedStep);
      if (!check.valid || check.matchedStep === null) {
        return NextResponse.json({ ok: false, error: check.reason || "Invalid TOTP code." }, { status: 401 });
      }
      const recoveryCodes = generateRecoveryCodes(8);
      await store.saveAdminTotp({
        ...existing,
        recoveryCodeHashes: recoveryCodes.map(hashRecoveryCode),
        lastUsedStep: check.matchedStep,
        updatedAt: new Date().toISOString(),
      });
      await store.appendAuditLog({
        actorId: sess.admin.id,
        actorEmail: sess.admin.email,
        action: "ADMIN_RECOVERY_CODES_ROTATED",
        targetType: "admin_totp",
        targetId: sess.admin.id,
        beforeState: null,
        afterState: { count: recoveryCodes.length },
        comment: "Rotated single-use recovery codes",
        ipPrefix,
      });
      return NextResponse.json({
        ok: true,
        recoveryCodes,
      });
    }

    // Initial TOTP enrollment
    const idCheck = await requireAdminIdentity(req);
    if (!idCheck.allowed) return idCheck.response;

    const existing = await store.getAdminTotp(idCheck.admin.id);
    if (existing?.isEnabled) {
      return NextResponse.json(
        { ok: false, error: "2FA is already enabled. Verify with your authenticator code." },
        { status: 409 }
      );
    }

    const secret = generateTotpSecret();
    const otpauthUri = buildOtpAuthUri(idCheck.admin.email, secret, "Vyrexo Admin");
    const qrDataUrl = await QRCode.toDataURL(otpauthUri, {
      margin: 1,
      width: 220,
      color: { dark: "#0f172a", light: "#ffffff" },
    });
    const recoveryCodes = generateRecoveryCodes(8);
    const now = new Date().toISOString();

    await store.saveAdminTotp({
      userId: idCheck.admin.id,
      secretEncrypted: encryptSecret(secret),
      isEnabled: false,
      recoveryCodeHashes: recoveryCodes.map(hashRecoveryCode),
      lastUsedStep: 0,
      enrolledAt: null,
      updatedAt: now,
    });

    await store.appendAuditLog({
      actorId: idCheck.admin.id,
      actorEmail: idCheck.admin.email,
      action: "ADMIN_2FA_SETUP_STARTED",
      targetType: "admin_totp",
      targetId: idCheck.admin.id,
      beforeState: null,
      afterState: { isEnabled: false },
      comment: "Generated pending TOTP enrollment secret",
      ipPrefix,
    });

    return NextResponse.json({
      ok: true,
      secret,
      otpauthUri,
      qrDataUrl,
      recoveryCodes,
    });
  } catch (err: unknown) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to initialize 2FA." },
      { status: 500 }
    );
  }
}
