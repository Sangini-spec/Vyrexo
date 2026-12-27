"use client";

import type { BuildAccessErrorPayload } from "./types";

const GUEST_TOKEN_STORAGE_KEY = "vyrexo_guest_token";
const SUPABASE_TOKEN_STORAGE_KEY = "vyrexo-auth";

export function getStoredGuestToken(): string | null {
  try {
    return localStorage.getItem(GUEST_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredGuestToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(GUEST_TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(GUEST_TOKEN_STORAGE_KEY);
  } catch {}
}

export function getStoredSupabaseAccessToken(): string | null {
  try {
    const raw = localStorage.getItem(SUPABASE_TOKEN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.access_token || parsed?.currentSession?.access_token || null;
  } catch {
    return null;
  }
}

export function getAuthHeaders(extra?: HeadersInit): Headers {
  const headers = new Headers(extra);
  const accessToken = getStoredSupabaseAccessToken();
  const guestToken = getStoredGuestToken();

  if (accessToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${accessToken}`);
  } else if (guestToken && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${guestToken}`);
  }

  if (guestToken && !headers.has("x-vyrexo-guest-token")) {
    headers.set("x-vyrexo-guest-token", guestToken);
  }
  return headers;
}

export function emitBuildAccessEvent(payload: BuildAccessErrorPayload): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent("vyrexo-build-access-required", { detail: payload }));
}

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = getAuthHeaders(init.headers);
  const res = await fetch(input, {
    ...init,
    headers,
    credentials: init.credentials || "same-origin",
  });

  if (res.status === 403 || res.status === 429) {
    try {
      const cloned = res.clone();
      const body = await cloned.json();
      if (
        body?.code === "BUILD_ACCESS_REQUIRED" ||
        body?.code === "BUILD_QUOTA_EXCEEDED"
      ) {
        emitBuildAccessEvent(body as BuildAccessErrorPayload);
      }
    } catch {}
  }

  return res;
}
