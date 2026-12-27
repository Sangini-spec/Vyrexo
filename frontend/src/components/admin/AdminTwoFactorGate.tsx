"use client";

import { useState } from "react";
import Link from "next/link";
import { ShieldCheck, KeyRound, Lock, Copy, Check, Loader2, ArrowLeft } from "lucide-react";
import { authFetch } from "@/lib/access-control/client";
import { SOLE_ADMIN_EMAIL } from "@/lib/access-control/types";

interface AdminTwoFactorGateProps {
  supabaseAuthActive: boolean;
  authenticated: boolean;
  currentEmail: string | null;
  isSoleAdminIdentity: boolean;
  totpEnrolled: boolean;
  onStatusChange: () => Promise<void>;
}

export function AdminTwoFactorGate({
  supabaseAuthActive,
  authenticated,
  currentEmail,
  isSoleAdminIdentity,
  totpEnrolled,
  onStatusChange,
}: AdminTwoFactorGateProps) {
  const [adminEmail, setAdminEmail] = useState("");
  const [passcode, setPasscode] = useState("");
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Enrollment state
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [copiedKey, setCopiedKey] = useState(false);
  const [copiedRecovery, setCopiedRecovery] = useState(false);

  const handleLocalPreAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await fetch("/api/admin/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: adminEmail.trim(), passcode: passcode.trim() }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Admin verification failed.");
      } else {
        await onStatusChange();
      }
    } catch {
      setError("Network error while verifying admin identity.");
    } finally {
      setLoading(false);
    }
  };

  const handleStartEnrollment = async () => {
    setError(null);
    setLoading(true);
    try {
      const res = await authFetch("/api/admin/2fa/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "setup" }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Unable to start 2FA enrollment.");
      } else {
        setQrDataUrl(data.qrDataUrl);
        setSecret(data.secret);
        setRecoveryCodes(data.recoveryCodes || []);
      }
    } catch {
      setError("Network error starting 2FA enrollment.");
    } finally {
      setLoading(false);
    }
  };

  const handleVerifyCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res = await authFetch("/api/admin/2fa/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: code.trim(), useRecoveryCode: useRecovery }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Verification failed.");
      } else {
        await onStatusChange();
      }
    } catch {
      setError("Network error verifying 2FA code.");
    } finally {
      setLoading(false);
    }
  };

  const copyText = (text: string, kind: "secret" | "recovery") => {
    navigator.clipboard?.writeText(text).catch(() => {});
    if (kind === "secret") {
      setCopiedKey(true);
      setTimeout(() => setCopiedKey(false), 1800);
    } else {
      setCopiedRecovery(true);
      setTimeout(() => setCopiedRecovery(false), 1800);
    }
  };

  // Unauthorized Supabase user (not sanginitripathi8@gmail.com)
  if (supabaseAuthActive && authenticated && !isSoleAdminIdentity) {
    return (
      <div className="mx-auto max-w-md py-16 px-4">
        <div
          className="rounded-xl border p-6"
          style={{ background: "var(--card)", borderColor: "var(--border2)" }}
        >
          <div className="flex items-center gap-2.5 text-red-500">
            <Lock className="h-5 w-5" />
            <h1 className="text-base font-semibold">Admin Access Restricted</h1>
          </div>
          <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--text3)" }}>
            Signed in as <span className="font-mono">{currentEmail || "unknown"}</span>. This portal
            is strictly restricted to the sole admin account ({SOLE_ADMIN_EMAIL}).
          </p>
          <Link
            href="/app"
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-medium"
            style={{ borderColor: "var(--border2)", color: "var(--text2)" }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Return to Vyrexo
          </Link>
        </div>
      </div>
    );
  }

  // Supabase Auth active but not signed in
  if (supabaseAuthActive && !authenticated) {
    return (
      <div className="mx-auto max-w-md py-16 px-4">
        <div
          className="rounded-xl border p-6"
          style={{ background: "var(--card)", borderColor: "var(--border2)" }}
        >
          <div className="flex items-center gap-2.5" style={{ color: "var(--text)" }}>
            <ShieldCheck className="h-5 w-5" style={{ color: "var(--steel)" }} />
            <h1 className="text-base font-semibold">Sign In Required</h1>
          </div>
          <p className="mt-3 text-xs leading-relaxed" style={{ color: "var(--text3)" }}>
            Sign in with the sole admin account ({SOLE_ADMIN_EMAIL}) to continue to 2FA verification.
          </p>
          <Link
            href="/auth"
            className="mt-5 inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white"
            style={{ background: "var(--midnight)" }}
          >
            Go to Sign In
          </Link>
        </div>
      </div>
    );
  }

  // Local mode pre-auth (when Supabase Auth isn't configured)
  if (!supabaseAuthActive && !isSoleAdminIdentity) {
    return (
      <div className="mx-auto max-w-md py-16 px-4">
        <div
          className="rounded-xl border p-6"
          style={{ background: "var(--card)", borderColor: "var(--border2)" }}
        >
          <div className="flex items-center gap-2.5" style={{ color: "var(--text)" }}>
            <ShieldCheck className="h-5 w-5" style={{ color: "var(--steel)" }} />
            <h1 className="text-base font-semibold">Vyrexo Admin Portal</h1>
          </div>
          <p className="mt-2 text-xs leading-relaxed" style={{ color: "var(--text3)" }}>
            Restricted strictly to the sole admin account. Enter your admin email to proceed to
            authenticator 2FA verification (30-minute session timeout).
          </p>
          <form onSubmit={handleLocalPreAuth} className="mt-5 space-y-3">
            <div>
              <label className="mb-1 block text-[11px] font-medium" style={{ color: "var(--text4)" }}>
                Admin Email
              </label>
              <input
                type="email"
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                placeholder={SOLE_ADMIN_EMAIL}
                required
                className="w-full rounded-lg border px-3 py-2 text-xs outline-none"
                style={{
                  background: "var(--input)",
                  borderColor: "var(--border2)",
                  color: "var(--text)",
                }}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px] font-medium" style={{ color: "var(--text4)" }}>
                Admin Passcode (if configured in server env)
              </label>
              <input
                type="password"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Leave blank if using TOTP 2FA only"
                className="w-full rounded-lg border px-3 py-2 text-xs outline-none"
                style={{
                  background: "var(--input)",
                  borderColor: "var(--border2)",
                  color: "var(--text)",
                }}
              />
            </div>
            {error && <p className="text-xs text-red-500">{error}</p>}
            <button
              type="submit"
              disabled={loading}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              style={{ background: "var(--midnight)" }}
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
              Continue to 2FA
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Sole admin verified — now enroll or verify TOTP 2FA
  return (
    <div className="mx-auto max-w-lg py-12 px-4">
      <div
        className="rounded-xl border p-6"
        style={{ background: "var(--card)", borderColor: "var(--border2)" }}
      >
        <div className="flex items-center gap-2.5" style={{ color: "var(--text)" }}>
          <ShieldCheck className="h-5 w-5" style={{ color: "var(--steel)" }} />
          <div>
            <h1 className="text-base font-semibold">
              {totpEnrolled ? "Two-Factor Verification" : "Set Up Authenticator 2FA"}
            </h1>
            <p className="text-[11px] font-mono" style={{ color: "var(--text4)" }}>
              {SOLE_ADMIN_EMAIL} &middot; 30-min session timeout
            </p>
          </div>
        </div>

        {!totpEnrolled && !qrDataUrl ? (
          <div className="mt-5 space-y-4">
            <p className="text-xs leading-relaxed" style={{ color: "var(--text3)" }}>
              Protect the Admin Portal with an authenticator app (Google Authenticator, Authy,
              1Password, or Apple Passwords). You will also receive 8 single-use recovery codes.
            </p>
            {error && <p className="text-xs text-red-500">{error}</p>}
            <button
              type="button"
              onClick={handleStartEnrollment}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              style={{ background: "var(--midnight)" }}
            >
              {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <KeyRound className="h-3.5 w-3.5" />}
              Generate Authenticator QR Code
            </button>
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            {qrDataUrl && secret && (
              <div
                className="space-y-4 rounded-lg border p-4"
                style={{ background: "var(--surface)", borderColor: "var(--border2)" }}
              >
                <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-start">
                  <img
                    src={qrDataUrl}
                    alt="Authenticator QR Code"
                    width={156}
                    height={156}
                    className="rounded-lg border bg-white p-1.5"
                    style={{ borderColor: "var(--border2)" }}
                  />
                  <div className="flex-1 space-y-2 text-xs">
                    <p className="font-medium" style={{ color: "var(--text2)" }}>
                      1. Scan this QR code in your authenticator app
                    </p>
                    <p style={{ color: "var(--text4)" }}>
                      Or enter this Base32 key manually:
                    </p>
                    <div
                      className="flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 font-mono text-[11px]"
                      style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
                    >
                      <span className="truncate">{secret}</span>
                      <button
                        type="button"
                        onClick={() => copyText(secret, "secret")}
                        className="shrink-0 opacity-80 hover:opacity-100"
                        title="Copy secret"
                      >
                        {copiedKey ? <Check className="h-3.5 w-3.5 text-emerald-500" /> : <Copy className="h-3.5 w-3.5" />}
                      </button>
                    </div>
                  </div>
                </div>

                {recoveryCodes.length > 0 && (
                  <div className="border-t pt-3" style={{ borderColor: "var(--border2)" }}>
                    <div className="mb-1.5 flex items-center justify-between">
                      <span className="text-[11px] font-medium text-amber-500">
                        Save your 8 single-use recovery codes now
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText(recoveryCodes.join("\n"), "recovery")}
                        className="inline-flex items-center gap-1 text-[11px]"
                        style={{ color: "var(--steel)" }}
                      >
                        {copiedRecovery ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                        {copiedRecovery ? "Copied" : "Copy all"}
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                      {recoveryCodes.map((rc) => (
                        <div
                          key={rc}
                          className="rounded border px-2 py-1 text-center tabular-nums"
                          style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text2)" }}
                        >
                          {rc}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            <form onSubmit={handleVerifyCode} className="space-y-3">
              <div>
                <label className="mb-1 block text-[11px] font-medium" style={{ color: "var(--text4)" }}>
                  {useRecovery
                    ? "Enter a single-use recovery code"
                    : "Enter the 6-digit code from your authenticator app"}
                </label>
                <input
                  type="text"
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  placeholder={useRecovery ? "XXXXX-XXXXX" : "123456"}
                  inputMode={useRecovery ? "text" : "numeric"}
                  autoComplete="one-time-code"
                  required
                  className="w-full rounded-lg border px-3 py-2 font-mono text-sm tracking-widest outline-none tabular-nums"
                  style={{
                    background: "var(--input)",
                    borderColor: "var(--border2)",
                    color: "var(--text)",
                  }}
                />
              </div>

              {error && <p className="text-xs text-red-500">{error}</p>}

              <div className="flex items-center justify-between gap-2">
                {totpEnrolled ? (
                  <button
                    type="button"
                    onClick={() => {
                      setUseRecovery((v) => !v);
                      setCode("");
                      setError(null);
                    }}
                    className="text-xs hover:underline"
                    style={{ color: "var(--steel)" }}
                  >
                    {useRecovery ? "Use 6-digit authenticator code" : "Use a recovery code instead"}
                  </button>
                ) : (
                  <span className="text-[11px]" style={{ color: "var(--text4)" }}>
                    2. Confirm code to activate 2FA
                  </span>
                )}
                <button
                  type="submit"
                  disabled={loading}
                  className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
                  style={{ background: "var(--midnight)" }}
                >
                  {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Verify &amp; Unlock
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
