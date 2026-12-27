"use client";

import { useEffect, useState, useCallback } from "react";
import {
  CheckCircle2,
  XCircle,
  RotateCcw,
  Plus,
  Search,
  FlaskConical,
  Loader2,
  ExternalLink,
} from "lucide-react";
import { authFetch } from "@/lib/access-control/client";
import type { FeatureFlagRecord, FeatureFlagStatus } from "@/lib/access-control/types";

interface FeatureApprovalTabProps {
  onSessionExpired: () => void;
}

const STATUS_META: Record<FeatureFlagStatus, { label: string; color: string }> = {
  IN_TESTING: { label: "In Testing", color: "text-amber-500" },
  APPROVED: { label: "Approved", color: "text-emerald-500" },
  LIVE: { label: "Live", color: "text-emerald-500" },
  REJECTED: { label: "Rejected", color: "text-red-500" },
};

export function FeatureApprovalTab({ onSessionExpired }: FeatureApprovalTabProps) {
  const [flags, setFlags] = useState<FeatureFlagRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | FeatureFlagStatus>("ALL");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [rejectComment, setRejectComment] = useState("");
  const [decisionBusy, setDecisionBusy] = useState(false);

  // Create form state
  const [showCreate, setShowCreate] = useState(false);
  const [newKey, setNewKey] = useState("");
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newBefore, setNewBefore] = useState("");
  const [newAfter, setNewAfter] = useState("");
  const [creating, setCreating] = useState(false);

  const loadFlags = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await authFetch("/api/admin/features");
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Failed to load feature flags.");
      } else {
        const list: FeatureFlagRecord[] = data.features || [];
        setFlags(list);
        if (!selectedId && list.length > 0) setSelectedId(list[0].id);
      }
    } catch {
      setError("Network error loading feature flags.");
    } finally {
      setLoading(false);
    }
  }, [onSessionExpired, selectedId]);

  useEffect(() => {
    loadFlags();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const filtered = flags.filter((f) => {
    if (statusFilter !== "ALL" && f.status !== statusFilter) return false;
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      f.name.toLowerCase().includes(q) ||
      f.key.toLowerCase().includes(q) ||
      f.description.toLowerCase().includes(q)
    );
  });

  const selected = flags.find((f) => f.id === selectedId) || filtered[0] || null;

  const handleDecision = async (
    id: string,
    decision: "APPROVE" | "REJECT" | "ROLLBACK"
  ) => {
    setError(null);
    if (decision === "REJECT" && !rejectComment.trim()) {
      setError("Please add a rejection comment before rejecting.");
      return;
    }
    setDecisionBusy(true);
    try {
      const res = await authFetch(`/api/admin/features/${id}/decision`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          decision,
          comment: rejectComment.trim() || undefined,
        }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Failed to apply decision.");
      } else {
        setRejectComment("");
        await loadFlags();
      }
    } catch {
      setError("Network error applying decision.");
    } finally {
      setDecisionBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const res = await authFetch("/api/admin/features", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          key: newKey.trim(),
          name: newName.trim(),
          description: newDesc.trim(),
          beforeSummary: newBefore.trim(),
          afterSummary: newAfter.trim(),
        }),
      });
      if (res.status === 401) {
        onSessionExpired();
        return;
      }
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Failed to create feature flag.");
      } else {
        setShowCreate(false);
        setNewKey("");
        setNewName("");
        setNewDesc("");
        setNewBefore("");
        setNewAfter("");
        setSelectedId(data.feature?.id || null);
        await loadFlags();
      }
    } catch {
      setError("Network error creating feature flag.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          <div className="relative min-w-[220px] flex-1 max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5" style={{ color: "var(--text4)" }} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search feature flags..."
              className="w-full rounded-lg border py-1.5 pl-8 pr-3 text-xs outline-none"
              style={{
                background: "var(--input)",
                borderColor: "var(--border2)",
                color: "var(--text)",
              }}
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value as "ALL" | FeatureFlagStatus)}
            className="rounded-lg border px-2.5 py-1.5 text-xs outline-none"
            style={{
              background: "var(--input)",
              borderColor: "var(--border2)",
              color: "var(--text)",
            }}
          >
            <option value="ALL">All Statuses</option>
            <option value="IN_TESTING">In Testing</option>
            <option value="LIVE">Live / Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>
        </div>

        <button
          type="button"
          onClick={() => setShowCreate((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white whitespace-nowrap shrink-0"
          style={{ background: "var(--midnight)" }}
        >
          <Plus className="h-3.5 w-3.5" />
          New Feature Flag
        </button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-xs text-red-500">
          {error}
        </div>
      )}

      {showCreate && (
        <form
          onSubmit={handleCreate}
          className="grid gap-3 rounded-xl border p-4 sm:grid-cols-2"
          style={{ background: "var(--card)", borderColor: "var(--border2)" }}
        >
          <div>
            <label className="mb-1 block text-[11px] font-medium" style={{ color: "var(--text4)" }}>
              Feature Key (snake_case)
            </label>
            <input
              type="text"
              value={newKey}
              onChange={(e) => setNewKey(e.target.value)}
              placeholder="compact_voice_captions"
              required
              className="w-full rounded-lg border px-2.5 py-1.5 font-mono text-xs outline-none"
              style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium" style={{ color: "var(--text4)" }}>
              Display Name
            </label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Compact Voice Captions"
              required
              className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
            />
          </div>
          <div className="sm:col-span-2">
            <label className="mb-1 block text-[11px] font-medium" style={{ color: "var(--text4)" }}>
              Description
            </label>
            <input
              type="text"
              value={newDesc}
              onChange={(e) => setNewDesc(e.target.value)}
              placeholder="What changed and which user flow it affects..."
              className="w-full rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium" style={{ color: "var(--text4)" }}>
              Before Summary (Current UI)
            </label>
            <textarea
              value={newBefore}
              onChange={(e) => setNewBefore(e.target.value)}
              rows={2}
              className="w-full resize-none rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
            />
          </div>
          <div>
            <label className="mb-1 block text-[11px] font-medium" style={{ color: "var(--text4)" }}>
              After Summary (Proposed UI)
            </label>
            <textarea
              value={newAfter}
              onChange={(e) => setNewAfter(e.target.value)}
              rows={2}
              className="w-full resize-none rounded-lg border px-2.5 py-1.5 text-xs outline-none"
              style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
            />
          </div>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <button
              type="button"
              onClick={() => setShowCreate(false)}
              className="rounded-lg border px-3 py-1.5 text-xs"
              style={{ borderColor: "var(--border2)", color: "var(--text3)" }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={creating}
              className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium text-white disabled:opacity-50"
              style={{ background: "var(--midnight)" }}
            >
              {creating && <Loader2 className="h-3 w-3 animate-spin" />}
              Create in IN_TESTING
            </button>
          </div>
        </form>
      )}

      {/* Main Table + Inspector */}
      <div className="grid gap-5 xl:grid-cols-12">
        <div
          className="overflow-x-auto rounded-xl border xl:col-span-5"
          style={{ background: "var(--card)", borderColor: "var(--border2)" }}
        >
          {loading ? (
            <div className="space-y-2 p-4">
              {[1, 2, 3].map((i) => (
                <div key={i} className="h-10 animate-pulse rounded" style={{ background: "var(--surface2)" }} />
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-8 text-center text-xs" style={{ color: "var(--text4)" }}>
              No feature flags match the current filter.
            </div>
          ) : (
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b text-[11px]" style={{ borderColor: "var(--border2)", color: "var(--text4)" }}>
                  <th className="px-3 py-2 font-medium">Feature</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 text-right font-medium">Ver.</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((f) => {
                  const isSel = selected?.id === f.id;
                  const meta = STATUS_META[f.status];
                  return (
                    <tr
                      key={f.id}
                      onClick={() => setSelectedId(f.id)}
                      className="cursor-pointer border-b transition-colors last:border-b-0"
                      style={{
                        borderColor: "var(--border)",
                        background: isSel ? "var(--surface2)" : "transparent",
                      }}
                    >
                      <td className="px-3 py-2.5">
                        <div className="font-medium" style={{ color: "var(--text)" }}>
                          {f.name}
                        </div>
                        <div className="font-mono text-[10px]" style={{ color: "var(--text4)" }}>
                          {f.key}
                        </div>
                      </td>
                      <td className={`px-3 py-2.5 font-medium whitespace-nowrap ${meta.color}`}>
                        {meta.label}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums" style={{ color: "var(--text3)" }}>
                        v{f.version}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* Before / After Comparison & Approval Panel */}
        <div
          className="rounded-xl border p-5 xl:col-span-7"
          style={{ background: "var(--card)", borderColor: "var(--border2)" }}
        >
          {!selected ? (
            <div className="py-12 text-center text-xs" style={{ color: "var(--text4)" }}>
              Select a feature flag to inspect before/after changes and approve, reject, or roll back.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b pb-3" style={{ borderColor: "var(--border2)" }}>
                <div>
                  <div className="flex items-center gap-2">
                    <FlaskConical className="h-4 w-4 text-amber-500" />
                    <h3 className="text-sm font-semibold" style={{ color: "var(--text)" }}>
                      {selected.name}
                    </h3>
                  </div>
                  <p className="mt-1 font-mono text-[11px]" style={{ color: "var(--text4)" }}>
                    {selected.key} &middot; v{selected.version} &middot; Updated{" "}
                    {new Date(selected.updatedAt).toLocaleString()}
                  </p>
                  {selected.description && (
                    <p className="mt-1.5 text-xs" style={{ color: "var(--text3)" }}>
                      {selected.description}
                    </p>
                  )}
                </div>
                <span className={`text-xs font-semibold ${STATUS_META[selected.status].color}`}>
                  {STATUS_META[selected.status].label}
                </span>
              </div>

              {/* Before / After Comparison */}
              <div className="grid gap-3 md:grid-cols-2">
                <div
                  className="rounded-lg border p-3 text-xs"
                  style={{ background: "var(--surface)", borderColor: "var(--border2)" }}
                >
                  <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider" style={{ color: "var(--text4)" }}>
                    <span>Before (Live Baseline)</span>
                    {selected.beforePreviewUrl && (
                      <a
                        href={selected.beforePreviewUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 normal-case"
                        style={{ color: "var(--steel)" }}
                      >
                        Open <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                  <p className="leading-relaxed" style={{ color: "var(--text3)" }}>
                    {selected.beforeSummary || "No baseline summary recorded."}
                  </p>
                  {selected.beforeSnapshotJson && (
                    <pre
                      className="mt-2 overflow-x-auto rounded border p-2 font-mono text-[10px]"
                      style={{ background: "var(--code-bg)", borderColor: "var(--border2)", color: "var(--text3)" }}
                    >
                      {JSON.stringify(selected.beforeSnapshotJson, null, 2)}
                    </pre>
                  )}
                </div>

                <div
                  className="rounded-lg border p-3 text-xs"
                  style={{ background: "var(--surface)", borderColor: "rgba(59, 89, 152, 0.45)" }}
                >
                  <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-emerald-500">
                    <span>After (Proposed Change)</span>
                    {selected.afterPreviewUrl && (
                      <a
                        href={selected.afterPreviewUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 normal-case"
                        style={{ color: "var(--steel)" }}
                      >
                        Open <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                  <p className="leading-relaxed" style={{ color: "var(--text2)" }}>
                    {selected.afterSummary || "No proposed summary recorded."}
                  </p>
                  {selected.afterSnapshotJson && (
                    <pre
                      className="mt-2 overflow-x-auto rounded border p-2 font-mono text-[10px]"
                      style={{ background: "var(--code-bg)", borderColor: "var(--border2)", color: "var(--text2)" }}
                    >
                      {JSON.stringify(selected.afterSnapshotJson, null, 2)}
                    </pre>
                  )}
                </div>
              </div>

              {selected.adminComment && (
                <div
                  className="rounded-lg border px-3 py-2 text-xs"
                  style={{ background: "var(--surface)", borderColor: "var(--border2)", color: "var(--text3)" }}
                >
                  <span className="font-medium" style={{ color: "var(--text2)" }}>Last decision note:</span>{" "}
                  {selected.adminComment}
                </div>
              )}

              {/* Decision Controls */}
              <div className="space-y-2.5 border-t pt-3" style={{ borderColor: "var(--border2)" }}>
                <input
                  type="text"
                  value={rejectComment}
                  onChange={(e) => setRejectComment(e.target.value)}
                  placeholder="Optional note for Approve/Rollback, required for Reject..."
                  className="w-full rounded-lg border px-3 py-2 text-xs outline-none"
                  style={{ background: "var(--input)", borderColor: "var(--border2)", color: "var(--text)" }}
                />
                <div className="flex flex-wrap items-center justify-end gap-2">
                  {(selected.status === "LIVE" || selected.status === "APPROVED" || selected.status === "REJECTED") && (
                    <button
                      type="button"
                      disabled={decisionBusy}
                      onClick={() => handleDecision(selected.id, "ROLLBACK")}
                      className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-amber-500 disabled:opacity-50"
                      style={{ borderColor: "rgba(217, 119, 6, 0.5)" }}
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      Rollback to Testing
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={decisionBusy}
                    onClick={() => handleDecision(selected.id, "REJECT")}
                    className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium text-red-500 disabled:opacity-50"
                    style={{ borderColor: "rgba(220, 38, 38, 0.5)" }}
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Reject
                  </button>
                  <button
                    type="button"
                    disabled={decisionBusy}
                    onClick={() => handleDecision(selected.id, "APPROVE")}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    Approve &amp; Go Live
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
