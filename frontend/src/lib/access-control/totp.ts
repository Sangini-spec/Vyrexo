/**
 * RFC 6238 TOTP, AES-256-GCM secret encryption, recovery code hashing,
 * and opaque token helpers using Node's native crypto module.
 */
import crypto from "crypto";
import fs from "fs";
import path from "path";

const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const TOTP_STEP_SECONDS = 30;
const TOTP_DIGITS = 6;
const TOTP_WINDOW = 2; // +/- 2 steps (60s drift tolerance)

const globalSecrets = globalThis as unknown as {
  __vyrexoEphemeralTotpKey?: Buffer;
  __vyrexoEphemeralSessionSecret?: Buffer;
  __vyrexoSecretWarned?: boolean;
};

function resolveLocalSecretsPath(): string {
  const cwd = process.cwd();
  const candidates = [
    path.join(cwd, ".data", "access-control"),
    path.join(cwd, "..", ".data", "access-control"),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return path.join(dir, ".local-secrets.json");
    }
  }
  const base = path.basename(cwd) === "frontend" ? path.resolve(cwd, "..") : cwd;
  return path.join(base, ".data", "access-control", ".local-secrets.json");
}

function loadOrCreateLocalSecret(field: "totpEncryptionKey" | "sessionSigningSecret"): Buffer {
  const filePath = resolveLocalSecretsPath();
  let data: Record<string, string> = {};
  try {
    if (fs.existsSync(filePath)) {
      data = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, string>;
      if (typeof data[field] === "string" && data[field].length >= 32) {
        return crypto.createHash("sha256").update(data[field]).digest();
      }
    }
  } catch {
    data = {};
  }

  const fresh = crypto.randomBytes(32).toString("base64url");
  data[field] = fresh;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + "\n", {
      encoding: "utf8",
      mode: 0o600,
    });
  } catch {
    // Fall back to in-memory if filesystem is read-only
  }
  return crypto.createHash("sha256").update(fresh).digest();
}

function warnMissingEnvOnce() {
  if (globalSecrets.__vyrexoSecretWarned) return;
  globalSecrets.__vyrexoSecretWarned = true;
  if (!process.env.ADMIN_TOTP_ENCRYPTION_KEY || !process.env.ADMIN_SESSION_SECRET) {
    console.warn(
      "[vyrexo-admin] Using persisted local secrets in .data/access-control/.local-secrets.json. Set ADMIN_SESSION_SECRET and ADMIN_TOTP_ENCRYPTION_KEY in your production env for multi-instance deployments."
    );
  }
}

export function getTotpEncryptionKey(): Buffer {
  const configured = (process.env.ADMIN_TOTP_ENCRYPTION_KEY || "").trim();
  if (configured) {
    return crypto.createHash("sha256").update(configured).digest();
  }
  warnMissingEnvOnce();
  if (!globalSecrets.__vyrexoEphemeralTotpKey) {
    globalSecrets.__vyrexoEphemeralTotpKey = loadOrCreateLocalSecret("totpEncryptionKey");
  }
  return globalSecrets.__vyrexoEphemeralTotpKey;
}

export function getSessionSigningSecret(): Buffer {
  const configured = (process.env.ADMIN_SESSION_SECRET || "").trim();
  if (configured) {
    return crypto.createHash("sha256").update(configured).digest();
  }
  warnMissingEnvOnce();
  if (!globalSecrets.__vyrexoEphemeralSessionSecret) {
    globalSecrets.__vyrexoEphemeralSessionSecret = loadOrCreateLocalSecret("sessionSigningSecret");
  }
  return globalSecrets.__vyrexoEphemeralSessionSecret;
}

export function base32Encode(buffer: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (let i = 0; i < buffer.length; i++) {
    value = (value << 8) | buffer[i];
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  }
  return output;
}

export function base32Decode(input: string): Buffer {
  const clean = input.toUpperCase().replace(/[^A-Z2-7]/g, "");
  let bits = 0;
  let value = 0;
  const output: number[] = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      output.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(output);
}

export function generateTotpSecret(): string {
  return base32Encode(crypto.randomBytes(20));
}

export function buildOtpAuthUri(email: string, secret: string, issuer = "Vyrexo Admin"): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(email)}`;
  return `otpauth://totp/${label}?secret=${encodeURIComponent(secret)}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_STEP_SECONDS}`;
}

export function computeTotpAtStep(secretBase32: string, step: number): string {
  const key = base32Decode(secretBase32);
  const counter = Buffer.alloc(8);
  const bigStep = BigInt(step);
  counter.writeBigUInt64BE(bigStep);

  const hmac = crypto.createHmac("sha1", key).update(counter).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  const otp = binary % Math.pow(10, TOTP_DIGITS);
  return String(otp).padStart(TOTP_DIGITS, "0");
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function verifyTotpCode(
  secretBase32: string,
  candidate: string,
  lastUsedStep = 0,
  nowMs = Date.now()
): { valid: boolean; matchedStep: number | null; reason?: string } {
  const clean = candidate.replace(/\s+/g, "").trim();
  if (!/^\d{6}$/.test(clean)) {
    return { valid: false, matchedStep: null, reason: "Code must be 6 digits." };
  }

  const currentStep = Math.floor(nowMs / 1000 / TOTP_STEP_SECONDS);
  for (let delta = -TOTP_WINDOW; delta <= TOTP_WINDOW; delta++) {
    const step = currentStep + delta;
    if (step < 0) continue;
    const expected = computeTotpAtStep(secretBase32, step);
    if (safeEqualStrings(expected, clean)) {
      if (step <= lastUsedStep) {
        return {
          valid: false,
          matchedStep: null,
          reason: "This code was already used. Wait for the next 30-second code.",
        };
      }
      return { valid: true, matchedStep: step };
    }
  }
  return { valid: false, matchedStep: null, reason: "Invalid verification code." };
}

export function encryptSecret(plaintext: string): string {
  const key = getTotpEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptSecret(payload: string): string {
  const parts = payload.split(".");
  if (parts.length !== 3) throw new Error("Invalid encrypted secret format");
  const [ivB64, tagB64, dataB64] = parts;
  const key = getTotpEncryptionKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivB64, "base64url"));
  decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, "base64url")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = crypto.randomBytes(5).toString("hex").toUpperCase(); // 10 hex chars
    codes.push(`${raw.slice(0, 5)}-${raw.slice(5, 10)}`);
  }
  return codes;
}

export function hashRecoveryCode(code: string): string {
  const normalized = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(normalized, salt, 32).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyAndConsumeRecoveryCode(
  code: string,
  hashes: string[]
): { valid: boolean; remainingHashes: string[] } {
  const normalized = code.replace(/[^A-Za-z0-9]/g, "").toUpperCase();
  if (normalized.length < 8) return { valid: false, remainingHashes: hashes };

  for (let i = 0; i < hashes.length; i++) {
    const entry = hashes[i];
    const [salt, expectedHex] = entry.split(":");
    if (!salt || !expectedHex) continue;
    const derived = crypto.scryptSync(normalized, salt, 32);
    const expected = Buffer.from(expectedHex, "hex");
    if (derived.length === expected.length && crypto.timingSafeEqual(derived, expected)) {
      const remainingHashes = hashes.filter((_, idx) => idx !== i);
      return { valid: true, remainingHashes };
    }
  }
  return { valid: false, remainingHashes: hashes };
}

export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashOpaqueToken(token: string): string {
  return crypto.createHash("sha256").update(token).digest("hex");
}

/**
 * Signs a compact guest/local identity token (HMAC-SHA256) so server-issued
 * guest/local sessions cannot be forged or spoofed via headers.
 */
export function signIdentityToken(payload: Record<string, unknown>, ttlMs: number): string {
  const body = {
    ...payload,
    iat: Date.now(),
    exp: Date.now() + ttlMs,
  };
  const encoded = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSessionSigningSecret())
    .update(encoded)
    .digest("base64url");
  return `${encoded}.${sig}`;
}

export function verifyIdentityToken<T = Record<string, unknown>>(token: string): T | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  if (!encoded || !sig) return null;

  const expected = crypto
    .createHmac("sha256", getSessionSigningSecret())
    .update(encoded)
    .digest("base64url");
  if (!safeEqualStrings(expected, sig)) return null;

  try {
    const parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (!parsed || typeof parsed.exp !== "number" || parsed.exp < Date.now()) {
      return null;
    }
    return parsed as T;
  } catch {
    return null;
  }
}
