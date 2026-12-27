"use client";

import { useState } from "react";
import { Lock, Clock, CheckCircle2, XCircle, ShieldAlert, Send, Loader2 } from "lucide-react";
import { authFetch, setStoredGuestToken } from "@/lib/access-control/client";
import type { BuildAccessStatus } from "@/lib/access-control/types";

interface BuildAccessRequestCardProps {
  status: BuildAccessStatus;
  userEmail?: string | null;
  isGuest?: boolean;
  adminComment?: string | null;
  isExpired?: boolean;
  quotaExhausted?: boolean;
  apiQuotaUsed?: number;
  apiQuotaLimit?: number | null;
  expiresAt?: string | null;
  onSubmitted?: () => void;
  onDismiss?: () => void;
}

export function BuildAccessRequestCard({
  status,
  userEmail,
  isGuest = false,
  adminComment,
  isExpired = false,
  quotaExhausted = false,
  apiQuotaUsed = 0,
  apiQuotaLimit = null,
  expiresAt = null,
  onSubmitted,
  onDismiss,
}: BuildAccessRequestCardProps) {
  const needsEmailInput = isGuest || !userEmail || userEmail === "guest@vyrexo.local" || userEmail === "dev@localhost";
  const [email, setEmail] = useState(needsEmailInput ? "" : userEmail || "");
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);

  const isPending = status === "PENDING" || Boolean(submittedMessage);
  const isRejected = status === "REJECTED" && !submittedMessage;
  const isRevoked = status === "REVOKED" && !submittedMessage;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (needsEmailInput && (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))) {
      setError("Please enter a valid email address so the admin can approve your request.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await authFetch("/api/access/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: needsEmailInput ? email.trim() : userEmail,
          reason: reason.trim() || "Requesting Build Access to create apps with Vyrexo.",
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setError(data.error || "Could not submit your request. Please try again.");
      } else {
        if (data.guestToken) {
          setStoredGuestToken(data.guestToken);
        }
        setSubmittedMessage(
          data.message || "Request sent. You can keep chatting normally while waiting for approval."
        );
        onSubmitted?.();
      }
    } catch {
      setError("Network error while submitting request.");
    } finally {
      setSubmitting(false);
    }
  };

  let icon = <Lock className="h-4 w-4 text-amber-500" />;
  let heading = "Build Access Required";
  let subtitle =
    "You can continue chatting with Rex normally anytime. App building, Claude coding, deployments, and workspace automation require admin approval.";

  if (isPending) {
    icon = <Clock className="h-4 w-4 text-amber-500" />;
    heading = "Build Access Pending Review";
    subtitle =
      submittedMessage ||
      "Your request is queued for admin approval. Keep chatting normally — building will unlock automatically once approved.";
  } else if (isRejected) {
    icon = <XCircle className="h-4 w-4 text-red-500" />;
    heading = "Build Access Declined";
    subtitle =
      "Your previous request was declined. Normal conversation remains available, or you can submit an updated request below.";
  } else if (isRevoked) {
    icon = <ShieldAlert className="h-4 w-4 text-red-500" />;
    heading = "Build Access Revoked";
    subtitle =
      "Your Build Access was revoked by the admin. You can continue normal conversation or request renewed access.";
  } else if (isExpired) {
    icon = <Clock className="h-4 w-4 text-amber-500" />;
    heading = "Build Access Expired";
    subtitle = expiresAt
      ? `Your approval expired on ${new Date(expiresAt).toLocaleDateString()}. Submit a renewal request below.`
      : "Your Build Access approval has expired. Submit a renewal request below.";
  } else if (quotaExhausted) {
    icon = <ShieldAlert className="h-4 w-4 text-amber-500" />;
    heading = "Build Quota Reached";
    subtitle = `You have used ${apiQuotaUsed} of ${apiQuotaLimit} approved builds. Request additional quota below while continuing normal chat.`;
  } else if (status === "APPROVED" && !isExpired && !quotaExhausted) {
    icon = <CheckCircle2 className="h-4 w-4 text-emerald-500" />;
    heading = "Build Access Approved";
    subtitle = "App building and coding agents are unlocked for your session.";
  }

  return (
    <div
      className="rounded-xl border p-4 text-sm transition-colors"
      style={{
        background: "var(--card)",
        borderColor: "var(--border2)",
        color: "var(--text2)",
      }}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          <div className="mt-0.5 shrink-0">{icon}</div>
          <div>
            <h4 className="font-semibold" style={{ color: "var(--text)" }}>
              {heading}
            </h4>
            <p className="mt-1 text-xs leading-relaxed" style={{ color: "var(--text3)" }}>
              {subtitle}
            </p>
            {adminComment && (isRejected || isRevoked) && (
              <p
                className="mt-2 rounded-md border px-2.5 py-1.5 text-xs"
                style={{
                  background: "var(--surface)",
                  borderColor: "var(--border2)",
                  color: "var(--text3)",
                }}
              >
                Admin note: {adminComment}
              </p>
            )}
          </div>
        </div>
        {onDismiss && (
          <button
            type="button"
            onClick={onDismiss}
            className="text-xs transition-opacity hover:opacity-80"
            style={{ color: "var(--text4)" }}
          >
            Dismiss
          </button>
        )}
      </div>

      {!isPending && status !== "APPROVED" && (
        <form
          onSubmit={handleSubmit}
          onKeyDown={(e) => e.stopPropagation()}
          className="mt-3 space-y-2.5"
        >
          {needsEmailInput && (
            <div>
              <label className="mb-1 block text-[11px] font-medium" style={{ color: "var(--text4)" }}>
                Your Email (for approval notification & unlock)
              </label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                required
                className="w-full rounded-lg border px-3 py-2 text-xs outline-none focus:ring-1"
                style={{
                  background: "var(--input)",
                  borderColor: "var(--border2)",
                  color: "var(--text)",
                }}
              />
            </div>
          )}
          <div>
            <label className="mb-1 block text-[11px] font-medium" style={{ color: "var(--text4)" }}>
              What would you like to build? (optional)
            </label>
            <textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              rows={2}
              maxLength={600}
              placeholder="Briefly describe your project or why you need Build Access..."
              className="w-full resize-none rounded-lg border px-3 py-2 text-xs outline-none focus:ring-1"
              style={{
                background: "var(--input)",
                borderColor: "var(--border2)",
                color: "var(--text)",
              }}
            />
          </div>

          {error && <p className="text-xs text-red-500">{error}</p>}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50"
              style={{ background: "var(--midnight)" }}
            >
              {submitting ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Sending Request...
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  Request Build Access
                </>
              )}
            </button>
          </div>
        </form>
      )}

      {(isExpired || quotaExhausted) && !isPending && (
        <form
          onSubmit={handleSubmit}
          onKeyDown={(e) => e.stopPropagation()}
          className="mt-3 flex items-center justify-end gap-2"
        >
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Note for renewal / more quota..."
            className="flex-1 rounded-lg border px-3 py-1.5 text-xs outline-none"
            style={{
              background: "var(--input)",
              borderColor: "var(--border2)",
              color: "var(--text)",
            }}
          />
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
            style={{ background: "var(--midnight)" }}
          >
            {submitting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Send className="h-3.5 w-3.5" />}
            Request Renewal
          </button>
        </form>
      )}
    </div>
  );
}
