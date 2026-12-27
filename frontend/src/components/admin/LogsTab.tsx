"use client";

import { useEffect, useState, useCallback } from "react";
import { Search, RefreshCw } from "lucide-react";
import { authFetch } from "@/lib/access-control/client";
import type { ApiUsageLogRecord, AuditLogRecord } from "@/lib/access-control/types";

interface LogsTabProps {
  onSessionExpired: () => void;
}

export function LogsTab({ onSessionExpired }: LogsTabProps) {
  const [mode, setMode] = useState<"audit" | "usage">("audit");
  const [auditLogs, setAuditLogs] = useState<AuditLogRecord[]>([]);
  const [usageLogs, setUsageLogs] = useState<ApiUsageLogRecord[]>([]);
  const [filter, setFilter] = useState("");
  const [tierFilter, setTierFilter] = useState("all");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs =
        mode === "audit"
          ? `type=audit&filter=${encodeURIComponent(filter)}`
          : `type=usage&filter=${encodeURIComponent(tierFilter)}`;
      const res = await authFetch(`/api/admin/logs?${qs}`);
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Failed to load logs.");
      } else if (mode === "audit") {
        setAuditLogs(data.auditLogs || []);
      } else {
        setUsageLogs(data.usageLogs || []);
      }
    } catch {
      setError("Network error loading logs.");
    } finally {
      setLoading(false);
    }
  }, [mode, filter, tierFilter, onSessionExpired]);

  useEffect(() => {
    loadLogs();
  }, [loadLogs]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="flex items-center gap-1 rounded-lg border p-0.5 text-xs"
          style={{ background: "var(--surface)", borderColor: "var(--border2)" }}
        >
          <button
            type="button"
            onClick={() => setMode("audit")}
            className="rounded-md px-3 py-1 font-medium"
            style={{
              background: mode === "audit" ? "var(--card)" : "transparent",
              color: mode === "audit" ? "var(--text)" : "var(--text4)",
            }}
          >
            Admin Audit Log
          </button>
          <button
            type="button"
            onClick={() => setMode("usage")}
            className="rounded-md px-3 py-1 font-medium"
            style={{
              background: mode === "usage" ? "var(--card)" : "transparent",
              color: mode === "usage" ? "var(--text)" : "var(--text4)",
            }}
          >
            API Usage Log
          </button>
        </div>

        <div className="flex items-center gap-2">
          {mode === "audit" ? (
            <div className="relative min-w-[200px]">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5" style={{ color: "var(--text4)" }} />
              <input
                type="text"
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter by action..."
                className="w-full rounded-lg border py-1.5 pl-8 pr-3 text-xs outline-none"
                style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
              />
            </div>
          ) : (
            <select
              value={tierFilter}
              onChange={(e) => setTierFilter(e.target.value)}
              className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
            >
              <option value="all">All Tiers</option>
              <option value="build">Build / Paid APIs</option>
              <option value="chat">Chat / Voice</option>
              <option value="admin">Admin</option>
            </select>
          )}
          <button
            type="button"
            onClick={loadLogs}
            className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs"
            style={{ borderColor: "var(--border2)", color: "var(--text2)" }}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}

      <div
        className="overflow-x-auto rounded-xl border"
        style={{ background: "var(--card)", borderColor: "var(--border2)" }}
      >
        {loading ? (
          <div className="space-y-2 p-4">
            {[1, 2, 3, 4].map((i) => (
              <div key={i} className="h-9 animate-pulse rounded" style={{ background: "var(--surface2)" }} />
            ))}
          </div>
        ) : mode === "audit" ? (
          auditLogs.length === 0 ? (
            <div className="p-10 text-center text-xs" style={{ color: "var(--text4)" }}>
              No audit log entries recorded yet.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b text-[11px]" style={{ borderColor: "var(--border2)", color: "var(--text4)" }}>
                  <th className="px-3 py-2 font-medium">Time</th>
                  <th className="px-3 py-2 font-medium">Action</th>
                  <th className="px-3 py-2 font-medium">Actor</th>
                  <th className="px-3 py-2 font-medium">Target</th>
                  <th className="px-3 py-2 font-medium">Comment</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.map((l) => (
                  <tr
                    key={l.id}
                    className="border-b last:border-b-0 hover:bg-[var(--surface2)]"
                    style={{ borderColor: "var(--border)" }}
                  >
                    <td className="px-3 py-2 font-mono text-[11px] tabular-nums whitespace-nowrap" style={{ color: "var(--text4)" }}>
                      {new Date(l.createdAt).toLocaleString()}
                    </td>
                    <td className="px-3 py-2 font-mono text-[11px] font-medium" style={{ color: "var(--text)" }}>
                      {l.action}
                    </td>
                    <td className="px-3 py-2 text-[11px]" style={{ color: "var(--text3)" }}>
                      {l.actorEmail || "system"}
                    </td>
                    <td className="px-3 py-2 font-mono text-[10px]" style={{ color: "var(--text4)" }}>
                      {l.targetType}{l.targetId ? `:${l.targetId.slice(0, 12)}` : ""}
                    </td>
                    <td className="max-w-[300px] truncate px-3 py-2" style={{ color: "var(--text3)" }} title={l.comment || ""}>
                      {l.comment || "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        ) : usageLogs.length === 0 ? (
          <div className="p-10 text-center text-xs" style={{ color: "var(--text4)" }}>
            No API usage entries recorded yet.
          </div>
        ) : (
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b text-[11px]" style={{ borderColor: "var(--border2)", color: "var(--text4)" }}>
                <th className="px-3 py-2 font-medium">Time</th>
                <th className="px-3 py-2 font-medium">Route</th>
                <th className="px-3 py-2 font-medium">Tier</th>
                <th className="px-3 py-2 font-medium">Caller</th>
                <th className="px-3 py-2 text-right font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Outcome</th>
                <th className="px-3 py-2 text-right font-medium">Quota</th>
              </tr>
            </thead>
            <tbody>
              {usageLogs.map((u) => (
                <tr
                  key={u.id}
                  className="border-b last:border-b-0 hover:bg-[var(--surface2)]"
                  style={{ borderColor: "var(--border)" }}
                >
                  <td className="px-3 py-2 font-mono text-[11px] tabular-nums whitespace-nowrap" style={{ color: "var(--text4)" }}>
                    {new Date(u.createdAt).toLocaleString()}
                  </td>
                  <td className="px-3 py-2 font-mono text-[11px]" style={{ color: "var(--text)" }}>
                    {u.route}
                  </td>
                  <td className="px-3 py-2 font-mono text-[10px] uppercase" style={{ color: "var(--steel)" }}>
                    {u.tier}
                  </td>
                  <td className="px-3 py-2 text-[11px]" style={{ color: "var(--text3)" }}>
                    {u.email || "guest/anon"}
                  </td>
                  <td className={`px-3 py-2 text-right font-mono tabular-nums ${u.allowed ? "text-emerald-500" : "text-red-500"}`}>
                    {u.statusCode}
                  </td>
                  <td className="px-3 py-2 text-[11px]" style={{ color: u.allowed ? "var(--text3)" : "#ef4444" }}>
                    {u.allowed ? "Allowed" : u.blockReason || "Blocked"}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums" style={{ color: "var(--text3)" }}>
                    {u.quotaCost}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
