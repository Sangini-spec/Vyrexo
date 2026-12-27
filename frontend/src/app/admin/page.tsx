"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  FlaskConical,
  UserCheck,
  ScrollText,
  ShieldCheck,
  Lock,
  ArrowLeft,
  Clock,
  Loader2,
} from "lucide-react";
import { ThemeToggle } from "@/components/shared/ThemeToggle";
import { VyrexoLogo } from "@/components/shared/VyrexoLogo";
import { AdminTwoFactorGate } from "@/components/admin/AdminTwoFactorGate";
import { FeatureApprovalTab } from "@/components/admin/FeatureApprovalTab";
import { AccessRequestsTab } from "@/components/admin/AccessRequestsTab";
import { LogsTab } from "@/components/admin/LogsTab";
import { SecurityTab } from "@/components/admin/SecurityTab";
import { authFetch } from "@/lib/access-control/client";
import { SOLE_ADMIN_EMAIL } from "@/lib/access-control/types";

export const dynamic = "force-dynamic";

type AdminTab = "features" | "requests" | "logs" | "security";

interface AdminSessionStatus {
  authenticated: boolean;
  email: string | null;
  supabaseAuthActive: boolean;
  isSoleAdminIdentity: boolean;
  totpEnrolled: boolean;
  sessionActive: boolean;
  recoveryCodesRemaining: number;
  activeSessionsCount: number;
  expiresAt: string | null;
  idleExpiresAt: string | null;
  remainingMs: number;
  pendingRequestsCount: number;
  storageBackend: "supabase" | "json";
}

function formatCountdown(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export default function AdminPortalPage() {
  const [tab, setTab] = useState<AdminTab>("features");
  const [status, setStatus] = useState<AdminSessionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [remainingMs, setRemainingMs] = useState(0);
  const [pendingCount, setPendingCount] = useState(0);

  const loadSessionStatus = useCallback(async () => {
    try {
      const res = await authFetch("/api/admin/session");
      const data = await res.json();
      if (res.ok && data.ok) {
        setStatus({
          authenticated: Boolean(data.authenticated),
          email: data.email || null,
          supabaseAuthActive: Boolean(data.supabaseAuthActive),
          isSoleAdminIdentity: Boolean(data.isSoleAdminIdentity),
          totpEnrolled: Boolean(data.totpEnrolled),
          sessionActive: Boolean(data.sessionActive),
          recoveryCodesRemaining: data.recoveryCodesRemaining ?? 0,
          activeSessionsCount: data.activeSessionsCount ?? 0,
          expiresAt: data.expiresAt || null,
          idleExpiresAt: data.idleExpiresAt || null,
          remainingMs: data.remainingMs ?? 0,
          pendingRequestsCount: data.pendingRequestsCount ?? 0,
          storageBackend: data.storageBackend || "json",
        });
        setRemainingMs(data.remainingMs ?? 0);
        setPendingCount(data.pendingRequestsCount ?? 0);
      }
    } catch {
      // Keep previous status on transient error
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadSessionStatus();
  }, [loadSessionStatus]);

  // Live 30-minute session countdown
  useEffect(() => {
    if (!status?.sessionActive) return;
    const id = setInterval(() => {
      setRemainingMs((prev) => {
        if (prev <= 1000) {
          loadSessionStatus();
          return 0;
        }
        return prev - 1000;
      });
    }, 1000);
    return () => clearInterval(id);
  }, [status?.sessionActive, loadSessionStatus]);

  const handleLock = async () => {
    await authFetch("/api/admin/session", { method: "DELETE" }).catch(() => {});
    await loadSessionStatus();
  };

  const handleRevokeAll = async () => {
    await authFetch("/api/admin/session?all=true", { method: "DELETE" }).catch(() => {});
    await loadSessionStatus();
  };

  const handleSessionExpired = useCallback(() => {
    loadSessionStatus();
  }, [loadSessionStatus]);

  const tabTitle =
    tab === "features"
      ? "Feature Approvals"
      : tab === "requests"
      ? "Build Access Requests"
      : tab === "logs"
      ? "Usage & Audit Logs"
      : "2FA & Security";

  return (
    <div className="min-h-screen" style={{ background: "var(--bg)", color: "var(--text)" }}>
      {/* Top Bar */}
      <header
        className="sticky top-0 z-20 flex h-14 items-center justify-between border-b px-4 backdrop-blur"
        style={{ background: "var(--bar)", borderColor: "var(--border2)" }}
      >
        <div className="flex items-center gap-3 text-xs">
          <Link href="/app" className="flex items-center gap-2 hover:opacity-85">
            <VyrexoLogo size="sm" />
          </Link>
          <span style={{ color: "var(--text4)" }}>/</span>
          <span className="font-medium" style={{ color: "var(--text2)" }}>Admin</span>
          {status?.sessionActive && (
            <>
              <span style={{ color: "var(--text4)" }}>/</span>
              <span style={{ color: "var(--text3)" }}>{tabTitle}</span>
            </>
          )}
        </div>

        <div className="flex items-center gap-3">
          {status?.sessionActive && (
            <>
              <span
                className="hidden items-center gap-1.5 font-mono text-[11px] tabular-nums sm:inline-flex"
                style={{ color: remainingMs < 5 * 60_000 ? "#d97706" : "var(--text3)" }}
                title="Remaining admin 2FA session time"
              >
                <Clock className="h-3.5 w-3.5" />
                {formatCountdown(remainingMs)}
              </span>
              <button
                type="button"
                onClick={handleLock}
                className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 hover:opacity-85"
                style={{ borderColor: "var(--border2)", color: "var(--text2)" }}
              >
                <Lock className="h-3.5 w-3.5" />
                Lock Admin
              </button>
            </>
          )}
          <ThemeToggle />
          <Link
            href="/app"
            className="inline-flex items-center gap-1 text-xs whitespace-nowrap shrink-0 hover:underline"
            style={{ color: "var(--steel)" }}
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            App
          </Link>
        </div>
      </header>

      {loading ? (
        <div className="flex min-h-[60vh] items-center justify-center">
          <Loader2 className="h-5 w-5 animate-spin" style={{ color: "var(--steel)" }} />
        </div>
      ) : !status?.sessionActive ? (
        <AdminTwoFactorGate
          supabaseAuthActive={Boolean(status?.supabaseAuthActive)}
          authenticated={Boolean(status?.authenticated)}
          currentEmail={status?.email || null}
          isSoleAdminIdentity={Boolean(status?.isSoleAdminIdentity)}
          totpEnrolled={Boolean(status?.totpEnrolled)}
          onStatusChange={loadSessionStatus}
        />
      ) : (
        <div className="mx-auto flex max-w-[1440px] flex-col md:flex-row">
          {/* Sidebar */}
          <aside
            className="w-full shrink-0 border-b p-4 md:min-h-[calc(100vh-3.5rem)] md:w-60 md:border-b-0 md:border-r"
            style={{ background: "var(--surface)", borderColor: "var(--border2)" }}
          >
            <div className="mb-4 px-2">
              <div className="text-[11px] font-medium uppercase tracking-wider" style={{ color: "var(--text4)" }}>
                Sole Admin
              </div>
              <div className="mt-0.5 truncate font-mono text-[11px]" style={{ color: "var(--text2)" }}>
                {SOLE_ADMIN_EMAIL}
              </div>
            </div>

            <nav className="flex flex-row gap-1 overflow-x-auto md:flex-col">
              <button
                type="button"
                onClick={() => setTab("features")}
                className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium whitespace-nowrap transition-colors"
                style={{
                  background: tab === "features" ? "var(--surface2)" : "transparent",
                  color: tab === "features" ? "var(--text)" : "var(--text3)",
                }}
              >
                <span className="flex items-center gap-2">
                  <FlaskConical className="h-4 w-4" />
                  Feature Approvals
                </span>
              </button>

              <button
                type="button"
                onClick={() => setTab("requests")}
                className="flex items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium whitespace-nowrap transition-colors"
                style={{
                  background: tab === "requests" ? "var(--surface2)" : "transparent",
                  color: tab === "requests" ? "var(--text)" : "var(--text3)",
                }}
              >
                <span className="flex items-center gap-2">
                  <UserCheck className="h-4 w-4" />
                  Access Requests
                </span>
                {pendingCount > 0 && (
                  <span className="rounded-full bg-amber-500 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white tabular-nums">
                    {pendingCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={() => setTab("logs")}
                className="flex items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium whitespace-nowrap transition-colors"
                style={{
                  background: tab === "logs" ? "var(--surface2)" : "transparent",
                  color: tab === "logs" ? "var(--text)" : "var(--text3)",
                }}
              >
                <ScrollText className="h-4 w-4" />
                Usage &amp; Audit Logs
              </button>

              <button
                type="button"
                onClick={() => setTab("security")}
                className="flex items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-medium whitespace-nowrap transition-colors"
                style={{
                  background: tab === "security" ? "var(--surface2)" : "transparent",
                  color: tab === "security" ? "var(--text)" : "var(--text3)",
                }}
              >
                <ShieldCheck className="h-4 w-4" />
                2FA &amp; Security
              </button>
            </nav>
          </aside>

          {/* Main Viewport */}
          <main className="flex-1 p-5 md:p-6">
            <div className="mb-5">
              <h1 className="text-lg font-semibold" style={{ color: "var(--text)" }}>
                {tabTitle}
              </h1>
              <p className="mt-0.5 text-xs" style={{ color: "var(--text4)" }}>
                {tab === "features" &&
                  "Preview IN_TESTING features, inspect before/after UI changes, and promote approved features live instantly."}
                {tab === "requests" &&
                  "Guests and unapproved users can chat normally. Approve, set quota/expiry, reject, or revoke their Build Access here."}
                {tab === "logs" &&
                  "Review every admin action and backend API enforcement decision across chat, build, and admin tiers."}
                {tab === "security" &&
                  "Manage TOTP authenticator recovery codes and active 30-minute admin sessions."}
              </p>
            </div>

            {tab === "features" && (
              <FeatureApprovalTab onSessionExpired={handleSessionExpired} />
            )}
            {tab === "requests" && (
              <AccessRequestsTab
                onPendingCountChange={setPendingCount}
                onSessionExpired={handleSessionExpired}
              />
            )}
            {tab === "logs" && <LogsTab onSessionExpired={handleSessionExpired} />}
            {tab === "security" && (
              <SecurityTab
                recoveryCodesRemaining={status.recoveryCodesRemaining}
                activeSessionsCount={status.activeSessionsCount}
                expiresAt={status.expiresAt}
                storageBackend={status.storageBackend}
                onRevokeAll={handleRevokeAll}
                onRefreshSession={loadSessionStatus}
                onSessionExpired={handleSessionExpired}
              />
            )}
          </main>
        </div>
      )}
    </div>
  );
}
