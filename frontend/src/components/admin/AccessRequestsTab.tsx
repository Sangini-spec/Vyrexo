"use client";

import { useEffect, useState, useCallback } from "react";
import { Search, CheckCircle2, XCircle, ShieldOff, Loader2, SlidersHorizontal } from "lucide-react";
import { authFetch } from "@/lib/access-control/client";
import {
  isSoleAdminEmail,
  type AccessRequestRecord,
  type AccessRequestStatus,
  type AppUserRecord,
} from "@/lib/access-control/types";

interface AccessRequestsTabProps {
  onPendingCountChange: (count: number) => void;
  onSessionExpired: () => void;
}

const STATUS_COLOR: Record<string, string> = {
  PENDING: "text-amber-500",
  APPROVED: "text-emerald-500",
  REJECTED: "text-red-500",
  REVOKED: "text-red-500",
  NONE: "text-[var(--text4)]",
};

export function AccessRequestsTab({
  onPendingCountChange,
  onSessionExpired,
}: AccessRequestsTabProps) {
  const [requests, setRequests] = useState<AccessRequestRecord[]>([]);
  const [users, setUsers] = useState<AppUserRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"ALL" | AccessRequestStatus>("ALL");
  const [search, setSearch] = useState("");
  const [view, setView] = useState<"requests" | "users">("requests");

  // Modal state for Approve / Edit Limits
  const [activeTarget, setActiveTarget] = useState<{
    id: string;
    email: string;
    mode: "APPROVE" | "UPDATE_LIMITS";
  } | null>(null);
  const [quotaInput, setQuotaInput] = useState("25");
  const [expiryInput, setExpiryInput] = useState("");
  const [commentInput, setCommentInput] = useState("");
  const [resetQuota, setResetQuota] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch(`/api/admin/requests?status=${filter}`);
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Failed to load access requests.");
      } else {
        setRequests(data.requests || []);
        setUsers(data.users || []);
        onPendingCountChange(data.pendingCount || 0);
      }
    } catch {
      setError("Network error loading access requests.");
    } finally {
      setLoading(false);
    }
  }, [filter, onPendingCountChange, onSessionExpired]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const applyDecision = async (
    targetId: string,
    decision: "APPROVE" | "REJECT" | "REVOKE" | "UPDATE_LIMITS",
    extra?: {
      apiQuotaLimit?: number | null;
      expiresAt?: string | null;
      comment?: string;
      resetQuotaUsed?: boolean;
    }
  ) => {
    setBusy(true);
    setError(null);
    try {
      const res = await authFetch(`/api/admin/requests/${targetId}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          ...extra,
        }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Failed to update build access.");
      } else {
        setActiveTarget(null);
        setCommentInput("");
        setResetQuota(false);
        await loadData();
      }
    } catch {
      setError("Network error updating build access.");
    } finally {
      setBusy(false);
    }
  };

  const submitModal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeTarget) return;
    const quotaVal = quotaInput.trim() === "" ? null : Math.max(0, parseInt(quotaInput, 10));
    if (quotaVal !== null && Number.isNaN(quotaVal)) {
      setError("Quota must be a whole number or left blank for unlimited.");
      return;
    }
    applyDecision(activeTarget.id, activeTarget.mode, {
      apiQuotaLimit: quotaVal,
      expiresAt: expiryInput ? new Date(expiryInput).toISOString() : null,
      comment: commentInput.trim() || undefined,
      resetQuotaUsed: resetQuota,
    });
  };

  const q = search.trim().toLowerCase();
  const filteredRequests = requests.filter(
    (r) =>
      !q ||
      r.email.toLowerCase().includes(q) ||
      r.displayName.toLowerCase().includes(q) ||
      r.reason.toLowerCase().includes(q)
  );
  const filteredUsers = users.filter(
    (u) => !q || u.email.toLowerCase().includes(q) || u.displayName.toLowerCase().includes(q)
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 rounded-lg border p-0.5 text-xs" style={{ background: "var(--surface)", borderColor: "var(--border2)" }}>
          <button
            type="button"
            onClick={() => setView("requests")}
            className="rounded-md px-3 py-1 font-medium transition-colors"
            style={{
              background: view === "requests" ? "var(--card)" : "transparent",
              color: view === "requests" ? "var(--text)" : "var(--text4)",
            }}
          >
            Requests Queue
          </button>
          <button
            type="button"
            onClick={() => setView("users")}
            className="rounded-md px-3 py-1 font-medium transition-colors"
            style={{
              background: view === "users" ? "var(--card)" : "transparent",
              color: view === "users" ? "var(--text)" : "var(--text4)",
            }}
          >
            All Users ({users.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-[200px]">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5" style={{ color: "var(--text4)" }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search email or note..."
              className="w-full rounded-lg border py-1.5 pl-8 pr-3 text-xs outline-none"
              style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
            />
          </div>
          {view === "requests" && (
            <select
              value={filter}
              onChange={(e) => setFilter(e.target.value as "ALL" | AccessRequestStatus)}
              className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
            >
              <option value="ALL">All Requests</option>
              <option value="PENDING">Pending</option>
              <option value="APPROVED">Approved</option>
              <option value="REJECTED">Rejected</option>
              <option value="REVOKED">Revoked</option>
            </select>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}

      {activeTarget && (
        <form
          onSubmit={submitModal}
          className="space-y-3 rounded-xl border p-4"
          style={{ background: "var(--card)", borderColor: "var(--midnight)" }}
        >
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold" style={{ color: "var(--text)" }}>
              {activeTarget.mode === "APPROVE" ? "Approve Build Access" : "Edit Build Limits"} &middot;{" "}
              <span className="font-mono">{activeTarget.email}</span>
            </h4>
            <button
              type="button"
              onClick={() => setActiveTarget(null)}
              className="text-xs"
              style={{ color: "var(--text4)" }}
            >
              Cancel
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-[11px]" style={{ color: "var(--text4)" }}>
                Build API Quota (blank = unlimited)
              </label>
              <input
                type="number"
                min="0"
                step="1"
                value={quotaInput}
                onChange={(e) => setQuotaInput(e.target.value)}
                className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs tabular-nums outline-none"
                style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px]" style={{ color: "var(--text4)" }}>
                Expiry Date (optional)
              </label>
              <input
                type="date"
                value={expiryInput}
                onChange={(e) => setExpiryInput(e.target.value)}
                className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs tabular-nums outline-none"
                style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
              />
            </div>
            <div>
              <label className="mb-1 block text-[11px]" style={{ color: "var(--text4)" }}>
                Admin Note (optional)
              </label>
              <input
                type="text"
                value={commentInput}
                onChange={(e) => setCommentInput(e.target.value)}
                placeholder="Approved for prototype..."
                className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
                style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
              />
            </div>
          </div>
          <div className="flex items-center justify-between pt-1">
            <label className="flex items-center gap-2 text-xs" style={{ color: "var(--text3)" }}>
              <input
                type="checkbox"
                checked={resetQuota}
                onChange={(e) => setResetQuota(e.target.checked)}
              />
              Reset used quota counter to 0
            </label>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            >
              {busy && <Loader2 className="h-3 w-3 animate-spin" />}
              {activeTarget.mode === "APPROVE" ? "Confirm Approval" : "Save Limits"}
            </button>
          </div>
        </form>
      )}

      <div
        className="overflow-x-auto rounded-xl border"
        style={{ background: "var(--card)", borderColor: "var(--border2)" }}
      >
        {loading ? (
          <div className="space-y-2 p-4">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-10 animate-pulse rounded" style={{ background: "var(--surface2)" }} />
            ))}
          </div>
        ) : view === "requests" ? (
          filteredRequests.length === 0 ? (
            <div className="p-10 text-center text-xs" style={{ color: "var(--text4)" }}>
              No Build Access requests found. Requests from guests and unapproved users appear here automatically.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b text-[11px]" style={{ borderColor: "var(--border2)", color: "var(--text4)" }}>
                  <th className="px-3 py-2.5 font-medium">Requester</th>
                  <th className="px-3 py-2.5 font-medium">Reason</th>
                  <th className="px-3 py-2.5 font-medium">Status</th>
                  <th className="px-3 py-2.5 text-right font-medium">Quota</th>
                  <th className="px-3 py-2.5 font-medium">Submitted</th>
                  <th className="px-3 py-2.5 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredRequests.map((r) => (
                  <tr
                    key={r.id}
                    className="border-b last:border-b-0 hover:bg-[var(--surface2)]"
                    style={{ borderColor: "var(--border)" }}
                  >
                    <td className="px-3 py-2.5">
                      <div className="font-medium" style={{ color: "var(--text)" }}>
                        {r.email}
                      </div>
                      <div className="text-[10px]" style={{ color: "var(--text4)" }}>
                        {r.displayName} {r.isGuest ? "(Guest)" : "(Signed in)"}
                      </div>
                    </td>
                    <td className="max-w-[260px] truncate px-3 py-2.5" style={{ color: "var(--text3)" }} title={r.reason}>
                      {r.reason || "—"}
                    </td>
                    <td className={`px-3 py-2.5 font-medium ${STATUS_COLOR[r.status] || ""}`}>
                      {r.status}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums" style={{ color: "var(--text3)" }}>
                      {r.quotaUsed ?? 0} / {r.quotaLimit ?? "∞"}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums" style={{ color: "var(--text4)" }}>
                      {new Date(r.createdAt).toLocaleDateString()}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="inline-flex items-center gap-1.5">
                        {r.status !== "APPROVED" && (
                          <button
                            type="button"
                            onClick={() => {
                              setQuotaInput(r.quotaLimit != null ? String(r.quotaLimit) : "25");
                              setExpiryInput(r.expiresAt ? r.expiresAt.slice(0, 10) : "");
                              setActiveTarget({ id: r.id, email: r.email, mode: "APPROVE" });
                            }}
                            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 px-2 py-1 text-[11px] font-medium text-emerald-500 hover:bg-emerald-500/10"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            Approve
                          </button>
                        )}
                        {r.status === "PENDING" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => applyDecision(r.id, "REJECT")}
                            className="inline-flex items-center gap-1 rounded border border-red-500/40 px-2 py-1 text-[11px] font-medium text-red-500 hover:bg-red-500/10"
                          >
                            <XCircle className="h-3 w-3" />
                            Reject
                          </button>
                        )}
                        {r.status === "APPROVED" && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => applyDecision(r.id, "REVOKE")}
                            className="inline-flex items-center gap-1 rounded border border-red-500/40 px-2 py-1 text-[11px] font-medium text-red-500 hover:bg-red-500/10"
                          >
                            <ShieldOff className="h-3 w-3" />
                            Revoke
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : (
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b text-[11px]" style={{ borderColor: "var(--border2)", color: "var(--text4)" }}>
                <th className="px-3 py-2.5 font-medium">Account</th>
                <th className="px-3 py-2.5 font-medium">Role</th>
                <th className="px-3 py-2.5 font-medium">Build Access</th>
                <th className="px-3 py-2.5 text-right font-medium">Quota</th>
                <th className="px-3 py-2.5 font-medium">Expires</th>
                <th className="px-3 py-2.5 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody>
              {filteredUsers.map((u) => {
                const isAdmin = isSoleAdminEmail(u.email);
                return (
                  <tr
                    key={u.id}
                    className="border-b last:border-b-0 hover:bg-[var(--surface2)]"
                    style={{ borderColor: "var(--border)" }}
                  >
                    <td className="px-3 py-2.5">
                      <div className="font-medium" style={{ color: "var(--text)" }}>
                        {u.email}
                      </div>
                      <div className="text-[10px]" style={{ color: "var(--text4)" }}>
                        {u.displayName} {u.isGuest ? "(Guest)" : ""}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px]" style={{ color: isAdmin ? "var(--steel)" : "var(--text4)" }}>
                      {isAdmin ? "admin (sole)" : "user"}
                    </td>
                    <td className={`px-3 py-2.5 font-medium ${STATUS_COLOR[u.buildAccessStatus] || ""}`}>
                      {u.buildAccessStatus}
                    </td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums" style={{ color: "var(--text3)" }}>
                      {u.apiQuotaUsed} / {u.apiQuotaLimit ?? "∞"}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-[11px] tabular-nums" style={{ color: "var(--text4)" }}>
                      {u.expiresAt ? new Date(u.expiresAt).toLocaleDateString() : "Never"}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {!isAdmin ? (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => {
                              setQuotaInput(u.apiQuotaLimit != null ? String(u.apiQuotaLimit) : "");
                              setExpiryInput(u.expiresAt ? u.expiresAt.slice(0, 10) : "");
                              setActiveTarget({ id: u.id, email: u.email, mode: "UPDATE_LIMITS" });
                            }}
                            className="inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px]"
                            style={{ borderColor: "var(--border2)", color: "var(--text2)" }}
                          >
                            <SlidersHorizontal className="h-3 w-3" />
                            Limits
                          </button>
                          {u.buildAccessStatus === "APPROVED" ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => applyDecision(u.id, "REVOKE")}
                              className="inline-flex items-center gap-1 rounded border border-red-500/40 px-2 py-1 text-[11px] text-red-500"
                            >
                              Revoke
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                setQuotaInput("25");
                                setExpiryInput("");
                                setActiveTarget({ id: u.id, email: u.email, mode: "APPROVE" });
                              }}
                              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 px-2 py-1 text-[11px] text-emerald-500"
                            >
                              Approve
                            </button>
                          )}
                        </div>
                      ) : (
                        <span className="text-[11px]" style={{ color: "var(--text4)" }}>
                          Protected
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
