/**
 * Sliding-window per-user and per-IP rate limiter + 2FA attempt lockout.
 * Runs in-process before any paid AI or builder API call.
 */

export interface RateLimitPolicy {
  bucket: string;
  limit: number;
  windowMs: number;
}

export const RATE_POLICIES = {
  chat: { bucket: "chat", limit: 30, windowMs: 60_000 },
  build: { bucket: "build", limit: 15, windowMs: 60_000 },
  voice: { bucket: "voice", limit: 25, windowMs: 60_000 },
  accessRequest: { bucket: "access_request", limit: 5, windowMs: 60_000 },
  admin2fa: { bucket: "admin_2fa", limit: 5, windowMs: 60_000 },
  adminApi: { bucket: "admin_api", limit: 120, windowMs: 60_000 },
} as const;

interface WindowEntry {
  timestamps: number[];
}

interface LockoutEntry {
  attempts: number;
  lockedUntil: number;
}

const globalLimiter = globalThis as unknown as {
  __vyrexoRateWindows?: Map<string, WindowEntry>;
  __vyrexo2faLockouts?: Map<string, LockoutEntry>;
};

if (!globalLimiter.__vyrexoRateWindows) {
  globalLimiter.__vyrexoRateWindows = new Map();
}
if (!globalLimiter.__vyrexo2faLockouts) {
  globalLimiter.__vyrexo2faLockouts = new Map();
}

const windows = globalLimiter.__vyrexoRateWindows;
const lockouts = globalLimiter.__vyrexo2faLockouts;

function pruneMapIfLarge() {
  if (windows.size < 2000) return;
  const now = Date.now();
  for (const [key, entry] of windows.entries()) {
    entry.timestamps = entry.timestamps.filter((t) => now - t < 5 * 60_000);
    if (entry.timestamps.length === 0) windows.delete(key);
  }
}

export function checkSlidingRateLimit(
  subjectKey: string,
  policy: RateLimitPolicy
): { allowed: boolean; remaining: number; retryAfterSec: number } {
  pruneMapIfLarge();
  const now = Date.now();
  const key = `${policy.bucket}:${subjectKey}`;
  const entry = windows.get(key) || { timestamps: [] };
  entry.timestamps = entry.timestamps.filter((t) => now - t < policy.windowMs);

  if (entry.timestamps.length >= policy.limit) {
    const oldest = entry.timestamps[0];
    const retryAfterSec = Math.max(1, Math.ceil((oldest + policy.windowMs - now) / 1000));
    windows.set(key, entry);
    return { allowed: false, remaining: 0, retryAfterSec };
  }

  entry.timestamps.push(now);
  windows.set(key, entry);
  return {
    allowed: true,
    remaining: Math.max(0, policy.limit - entry.timestamps.length),
    retryAfterSec: 0,
  };
}

const MAX_2FA_FAILURES = 5;
const LOCKOUT_MS = 10 * 60 * 1000; // 10 minutes

export function check2faLockout(key: string): { locked: boolean; retryAfterSec: number } {
  const entry = lockouts.get(key);
  if (!entry) return { locked: false, retryAfterSec: 0 };
  const now = Date.now();
  if (entry.lockedUntil > now) {
    return { locked: true, retryAfterSec: Math.ceil((entry.lockedUntil - now) / 1000) };
  }
  if (entry.lockedUntil > 0 && entry.lockedUntil <= now) {
    lockouts.delete(key);
  }
  return { locked: false, retryAfterSec: 0 };
}

export function record2faFailure(key: string): { locked: boolean; attemptsLeft: number } {
  const entry = lockouts.get(key) || { attempts: 0, lockedUntil: 0 };
  entry.attempts += 1;
  if (entry.attempts >= MAX_2FA_FAILURES) {
    entry.lockedUntil = Date.now() + LOCKOUT_MS;
    lockouts.set(key, entry);
    return { locked: true, attemptsLeft: 0 };
  }
  lockouts.set(key, entry);
  return { locked: false, attemptsLeft: MAX_2FA_FAILURES - entry.attempts };
}

export function clear2faFailures(key: string): void {
  lockouts.delete(key);
}
