"use client";

import Link from "next/link";
import { FlaskConical, ArrowRight, X } from "lucide-react";

interface TestModeBannerProps {
  featureKeys: string[];
  onExitPreview?: () => void;
}

export function TestModeBanner({ featureKeys, onExitPreview }: TestModeBannerProps) {
  if (!featureKeys.length) return null;

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-1.5 text-xs"
      style={{
        background: "rgba(217, 119, 6, 0.14)",
        borderColor: "rgba(217, 119, 6, 0.45)",
        color: "var(--text)",
      }}
      role="status"
    >
      <div className="flex items-center gap-2">
        <FlaskConical className="h-3.5 w-3.5 shrink-0 text-amber-500" />
        <span className="font-semibold tracking-wide text-amber-500">TEST MODE</span>
        <span style={{ color: "var(--text3)" }}>
          Visible only to admin &middot;{" "}
          <span className="font-mono text-[11px]" style={{ color: "var(--text2)" }}>
            {featureKeys.join(", ")}
          </span>
        </span>
      </div>
      <div className="flex items-center gap-3">
        <Link
          href="/admin"
          className="inline-flex items-center gap-1 font-medium text-amber-500 hover:underline whitespace-nowrap shrink-0"
        >
          Review in Admin Portal
          <ArrowRight className="h-3 w-3" />
        </Link>
        {onExitPreview && (
          <button
            type="button"
            onClick={onExitPreview}
            className="inline-flex items-center gap-1 text-xs opacity-80 hover:opacity-100 whitespace-nowrap shrink-0"
            style={{ color: "var(--text3)" }}
          >
            <X className="h-3.5 w-3.5" />
            Exit Preview
          </button>
        )}
      </div>
    </div>
  );
}
