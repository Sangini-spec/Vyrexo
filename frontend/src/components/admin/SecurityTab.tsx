"use client";

import { useState } from "react";
import { ShieldCheck, KeyRound, LogOut, Copy, Check, Loader2 } from "lucide-react";
import { authFetch } from "@/lib/access-control/client";
import { SOLE_ADMIN_EMAIL } from "@/lib/access-control/types";

interface SecurityTabProps {
  recoveryCodesRemaining: number;
  activeSessionsCount: number;
  expiresAt: string | null;
  storageBackend: "supabase" | "json";
  onRevokeAll: () => Promise<void>;
  onRefreshSession: () => Promise<void>;
  onSessionExpired: () => void;
}

export function SecurityTab({
  recoveryCodesRemaining,
  activeSessionsCount,
  expiresAt,
  storageBackend,
  onRevokeAll,
  onRefreshSession,
  onSessionExpired,
}: SecurityTabProps) {
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [newCodes, setNewCodes] = useState<string[]>([]);
  const [copied, setCopied] = useState(false);

  const handleRotateCodes = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch("/api/admin/2fa/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "regenerate_recovery", code: code.trim() }),
      });
      if (res.status === 401 && !code.trim()) {
        onSessionExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Could not rotate recovery codes.");
      } else {
        setNewCodes(data.recoveryCodes || []);
        setCode("");
        await onRefreshSession();
      }
    } catch {
      setError("Network error rotating recovery codes.");
    } finally {
      setBusy(false);
    }
  };

  const copyAll = () => {
    navigator.clipboard?.writeText(newCodes.join("\n")).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="max-w-2xl space-y-5">
      <div
        className="rounded-xl border p-5"
        style={{ background: "var(--card)", borderColor: "var(--border2)" }}
      >
        <div className="flex items-center gap-2.5" style={{ color: "var(--text)" }}>
          <ShieldCheck className="h-4 w-4 text-emerald-500" />
          <h3 className="text-sm font-semibold">Admin Identity &amp; Session Policy</h3>
        </div>
        <dl className="mt-4 grid gap-3 text-xs sm:grid-cols-2">
          <div className="border-b pb-2" style={{ borderColor: "var(--border)" }}>
            <dt className="text-[11px]" style={{ color: "var(--text4)" }}>Sole Admin Email</dt>
            <dd className="mt-0.5 font-mono" style={{ color: "var(--text)" }}>{SOLE_ADMIN_EMAIL}</dd>
          </div>
          <div className="border-b pb-2" style={{ borderColor: "var(--border)" }}>
            <dt className="text-[11px]" style={{ color: "var(--text4)" }}>Storage Adapter</dt>
            <dd className="mt-0.5 font-mono uppercase" style={{ color: "var(--steel)" }}>
              {storageBackend === "supabase" ? "Supabase Postgres" : "Local JSON Fallback (.data)"}
            </dd>
          </div>
          <div className="border-b pb-2" style={{ borderColor: "var(--border)" }}>
            <dt className="text-[11px]" style={{ color: "var(--text4)" }}>Active Admin Sessions</dt>
            <dd className="mt-0.5 font-mono tabular-nums" style={{ color: "var(--text)" }}>
              {activeSessionsCount}
            </dd>
          </div>
          <div className="border-b pb-2" style={{ borderColor: "var(--border)" }}>
            <dt className="text-[11px]" style={{ color: "var(--text4)" }}>Session Hard Timeout</dt>
            <dd className="mt-0.5 font-mono tabular-nums" style={{ color: "var(--text)" }}>
              {expiresAt ? new Date(expiresAt).toLocaleTimeString() : "30 min"}
            </dd>
          </div>
        </dl>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={onRevokeAll}
            className="inline-flex items-center gap-1.5 rounded-lg border border-red-500/40 px-3 py-1.5 text-xs font-medium text-red-500 hover:bg-red-500/10"
          >
            <LogOut className="h-3.5 w-3.5" />
            Revoke All Admin Sessions
          </button>
        </div>
      </div>

      <div
        className="rounded-xl border p-5"
        style={{ background: "var(--card)", borderColor: "var(--border2)" }}
      >
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2" style={{ color: "var(--text)" }}>
            <KeyRound className="h-4 w-4" style={{ color: "var(--steel)" }} />
            <h3 className="text-sm font-semibold">Single-Use Recovery Codes</h3>
          </div>
          <span className="font-mono text-xs tabular-nums" style={{ color: "var(--text3)" }}>
            {recoveryCodesRemaining} remaining
          </span>
        </div>
        <p className="mt-1.5 text-xs" style={{ color: "var(--text3)" }}>
          Rotate your 8 recovery codes anytime by confirming a fresh 6-digit code from your authenticator app.
        </p>

        <form onSubmit={handleRotateCodes} className="mt-4 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="6-digit TOTP code"
            inputMode="numeric"
            required
            className="w-48 rounded-lg border px-3 py-1.5 font-mono text-xs tracking-widest tabular-nums outline-none"
            style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
          />
          <button
            type="submit"
            disabled={busy}
            className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            style={{ background: "var(--midnight)" }}
          >
            {busy && <Loader2 className="h-3 w-3 animate-spin" />}
            Regenerate Codes
          </button>
        </form>

        {error && <p className="mt-2 text-xs text-red-500">{error}</p>}

        {newCodes.length > 0 && (
          <div
            className="mt-4 rounded-lg border p-3"
            style={{ background: "var(--surface)", borderColor: "var(--border2)" }}
          >
            <div className="mb-2 flex items-center justify-between text-[11px]">
              <span className="font-medium text-amber-500">Save these new recovery codes now</span>
              <button
                type="button"
                onClick={copyAll}
                className="inline-flex items-center gap-1"
                style={{ color: "var(--steel)" }}
              >
                {copied ? <Check className="h-3 w-3 text-emerald-500" /> : <Copy className="h-3 w-3" />}
                {copied ? "Copied" : "Copy all"}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px] sm:grid-cols-4">
              {newCodes.map((rc) => (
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
    </div>
  );
}
