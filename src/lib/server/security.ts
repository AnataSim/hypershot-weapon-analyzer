import crypto from "node:crypto";

export const SESSION_COOKIE_NAME = "hs_admin_sess";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days default admin persistence
const CHALLENGE_TTL_MS = 60 * 1000; // 60 seconds single-use ECDH challenge
const TIMESTAMP_SKEW_MS = 60 * 1000; // +/- 60s replay protection window

// In-memory replay & rate-limit guards (per serverless instance)
const usedNonces = new Map<string, number>();
const usedChallenges = new Map<string, number>();
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function pruneMap(map: Map<string, number>, now: number, maxSize = 4000) {
  if (map.size <= maxSize) return;
  for (const [k, exp] of map) {
    if (exp <= now) map.delete(k);
  }
  while (map.size > maxSize) {
    const firstKey = map.keys().next().value;
    if (!firstKey) break;
    map.delete(firstKey);
  }
}

export function getMasterKey(): Buffer {
  const raw = process.env.SERVER_MASTER_KEY;
  if (!raw || !/^[0-9a-fA-F]{64}$/.test(raw.trim())) {
    throw new Error("SERVER_MASTER_KEY is missing or invalid (expected 64 hex chars / 256-bit).");
  }
  return Buffer.from(raw.trim(), "hex");
}

export interface AesGcmEnvelope {
  iv: string; // base64 (12 bytes)
  ciphertext: string; // base64
  tag: string; // base64 (16 bytes)
}

export function aes256GcmEncrypt(plaintext: string, key: Buffer, aad: string): AesGcmEnvelope {
  if (key.length !== 32) {
    throw new Error("AES-256-GCM requires a 32-byte key.");
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(aad, "utf8"));
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    iv: iv.toString("base64"),
    ciphertext: encrypted.toString("base64"),
    tag: tag.toString("base64")
  };
}

export function aes256GcmDecrypt(env: AesGcmEnvelope, key: Buffer, aad: string): string {
  if (key.length !== 32) {
    throw new Error("AES-256-GCM requires a 32-byte key.");
  }
  const iv = Buffer.from(env.iv, "base64");
  const ciphertext = Buffer.from(env.ciphertext, "base64");
  const tag = Buffer.from(env.tag, "base64");
  if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
    throw new Error("Malformed AES-256-GCM envelope.");
  }
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(aad, "utf8"));
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString("utf8");
}

export function deriveHkdfKeys(ikm: Buffer, salt: string, context: string): { encKey: Buffer; macKey: Buffer } {
  const saltBuf = Buffer.from(salt, "utf8");
  const encKey = Buffer.from(
    crypto.hkdfSync("sha256", ikm, saltBuf, Buffer.from(`${context}:aes-256-gcm`, "utf8"), 32)
  );
  const macKey = Buffer.from(
    crypto.hkdfSync("sha256", ikm, saltBuf, Buffer.from(`${context}:hmac-sha256`, "utf8"), 32)
  );
  return { encKey, macKey };
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

export function computeRequestHmac(
  macKey: Buffer,
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
  rawBody: string
): Buffer {
  const bodyHash = sha256Hex(rawBody);
  const canonical = `${method.toUpperCase()}\n${path}\n${timestamp}\n${nonce}\n${bodyHash}`;
  return crypto.createHmac("sha256", macKey).update(canonical, "utf8").digest();
}

export function verifyRequestHmac(
  macKey: Buffer,
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
  rawBody: string,
  providedHex: string
): boolean {
  if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) return false;
  const expected = computeRequestHmac(macKey, method, path, timestamp, nonce, rawBody);
  const actual = Buffer.from(providedHex, "hex");
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

export function validateTimestampAndNonce(timestampHeader: string | null, nonceHeader: string | null): {
  ok: boolean;
  error?: string;
  timestamp: string;
  nonce: string;
} {
  if (!timestampHeader || !nonceHeader) {
    return { ok: false, error: "Missing authentication timestamp or nonce headers.", timestamp: "", nonce: "" };
  }
  const tsNum = Number(timestampHeader);
  if (!Number.isFinite(tsNum) || !/^\d{10,13}$/.test(timestampHeader.trim())) {
    return { ok: false, error: "Invalid request timestamp format.", timestamp: "", nonce: "" };
  }
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(nonceHeader.trim())) {
    return { ok: false, error: "Invalid request nonce format.", timestamp: "", nonce: "" };
  }
  const now = Date.now();
  const tsMs = timestampHeader.length <= 10 ? tsNum * 1000 : tsNum;
  if (Math.abs(now - tsMs) > TIMESTAMP_SKEW_MS) {
    return { ok: false, error: "Request timestamp expired or outside allowed skew window.", timestamp: "", nonce: "" };
  }
  pruneMap(usedNonces, now);
  if (usedNonces.has(nonceHeader)) {
    return { ok: false, error: "Replay detected: nonce already used.", timestamp: "", nonce: "" };
  }
  usedNonces.set(nonceHeader, now + TIMESTAMP_SKEW_MS * 2);
  return { ok: true, timestamp: timestampHeader.trim(), nonce: nonceHeader.trim() };
}

export function checkRateLimit(bucketKey: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) {
      if (v.resetAt <= now) rateBuckets.delete(k);
    }
  }
  const cur = rateBuckets.get(bucketKey);
  if (!cur || cur.resetAt <= now) {
    rateBuckets.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (cur.count >= maxRequests) return false;
  cur.count += 1;
  return true;
}

export function getClientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim().slice(0, 64) || "unknown";
  }
  return (req.headers.get("x-real-ip") || "unknown").trim().slice(0, 64);
}

export function assertSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true; // non-CORS same-origin or server-side checks
  const host = req.headers.get("host");
  if (!host) return false;
  try {
    const originUrl = new URL(origin);
    return originUrl.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}

export function verifyAdminCodeConstantTime(candidate: string): boolean {
  const stored = process.env.ADMIN_CODE_HASH?.trim();
  if (!stored) return false;
  // Strict 16-character alphanumeric code format
  if (!/^[A-Za-z0-9]{16}$/.test(candidate)) return false;

  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, saltHex, hashHex] = parts;
  if (!/^[0-9a-fA-F]{32}$/.test(saltHex) || !/^[0-9a-fA-F]{64}$/.test(hashHex)) return false;

  const expected = Buffer.from(hashHex, "hex");
  const derived = crypto.scryptSync(candidate, Buffer.from(saltHex, "hex"), 32, {
    N: 16384,
    r: 8,
    p: 1
  });
  return crypto.timingSafeEqual(expected, derived);
}

export interface SealedChallengePayload {
  cid: string;
  nonce: string;
  privJwk: JsonWebKey;
  exp: number;
}

export function createEcdhChallenge(): {
  challengeToken: string;
  serverPublicKeyJwk: JsonWebKey;
  challengeNonce: string;
  expiresAt: number;
} {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const serverPublicKeyJwk = publicKey.export({ format: "jwk" }) as JsonWebKey;
  const privJwk = privateKey.export({ format: "jwk" }) as JsonWebKey;
  const cid = crypto.randomBytes(16).toString("hex");
  const challengeNonce = crypto.randomBytes(16).toString("base64url");
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;

  const payload: SealedChallengePayload = { cid, nonce: challengeNonce, privJwk, exp: expiresAt };
  const sealed = aes256GcmEncrypt(JSON.stringify(payload), getMasterKey(), "hs:ecdh-challenge:v1");
  const challengeToken = Buffer.from(JSON.stringify(sealed), "utf8").toString("base64url");

  return { challengeToken, serverPublicKeyJwk, challengeNonce, expiresAt };
}

export function consumeEcdhChallenge(challengeToken: string): SealedChallengePayload {
  let env: AesGcmEnvelope;
  try {
    env = JSON.parse(Buffer.from(challengeToken, "base64url").toString("utf8")) as AesGcmEnvelope;
  } catch {
    throw new Error("Invalid challenge token encoding.");
  }
  const jsonText = aes256GcmDecrypt(env, getMasterKey(), "hs:ecdh-challenge:v1");
  const payload = JSON.parse(jsonText) as SealedChallengePayload;
  const now = Date.now();
  if (!payload.cid || !payload.exp || payload.exp < now) {
    throw new Error("Challenge expired. Please try again.");
  }
  pruneMap(usedChallenges, now);
  if (usedChallenges.has(payload.cid)) {
    throw new Error("Challenge already consumed.");
  }
  usedChallenges.set(payload.cid, payload.exp + 10000);
  return payload;
}

export function computeEcdhSharedSecret(serverPrivJwk: JsonWebKey, clientPubJwk: JsonWebKey): Buffer {
  const privKey = crypto.createPrivateKey({ key: serverPrivJwk as crypto.JsonWebKey, format: "jwk" });
  const pubKey = crypto.createPublicKey({ key: clientPubJwk as crypto.JsonWebKey, format: "jwk" });
  return crypto.diffieHellman({ privateKey: privKey, publicKey: pubKey });
}

export interface AdminSessionPayload {
  role: "admin";
  sid: string;
  channelSecretB64: string; // 32 random bytes used for per-request HKDF -> AES-256-GCM + HMAC-SHA256
  iat: number;
  exp: number;
}

export function createAdminSessionCookieValue(): { cookieValue: string; session: AdminSessionPayload } {
  const nowSec = Math.floor(Date.now() / 1000);
  const session: AdminSessionPayload = {
    role: "admin",
    sid: crypto.randomBytes(16).toString("hex"),
    channelSecretB64: crypto.randomBytes(32).toString("base64"),
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS
  };
  const env = aes256GcmEncrypt(JSON.stringify(session), getMasterKey(), "hs:admin-session:v1");
  const cookieValue = Buffer.from(JSON.stringify(env), "utf8").toString("base64url");
  return { cookieValue, session };
}

export function readAdminSessionFromCookie(cookieVal: string | undefined | null): AdminSessionPayload | null {
  if (!cookieVal) return null;
  try {
    const env = JSON.parse(Buffer.from(cookieVal, "base64url").toString("utf8")) as AesGcmEnvelope;
    const raw = aes256GcmDecrypt(env, getMasterKey(), "hs:admin-session:v1");
    const parsed = JSON.parse(raw) as AdminSessionPayload;
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      parsed.role !== "admin" ||
      typeof parsed.sid !== "string" ||
      typeof parsed.channelSecretB64 !== "string" ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function parseCookieHeader(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return null;
}

export function buildSessionCookieHeader(value: string, maxAgeSec: number): string {
  const secureFlag = process.env.NODE_ENV === "production" || process.env.VERCEL === "1" ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}${secureFlag}`;
}

export const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY"
};
