import crypto from "node:crypto";
import { safeJsonParse } from "@/lib/safeUrl";
import { claimSingleUseTokenAtomically } from "@/lib/server/firestoreAdmin";

export const PROD_SESSION_COOKIE = "__Host-hs_admin_sess";
export const DEV_SESSION_COOKIE = "hs_admin_sess";
export const REQUIRED_CUSTOM_HEADER = "Hypershot-WebCrypto";
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days default admin persistence
const CHALLENGE_TTL_MS = 60 * 1000; // 60 seconds single-use ECDH challenge
const TIMESTAMP_SKEW_MS = 60 * 1000; // +/- 60s replay protection window

const usedNoncesFast = new Map<string, number>();
const usedChallengesFast = new Map<string, number>();
const rateBucketsFast = new Map<string, { count: number; resetAt: number }>();
const DUMMY_SALT = Buffer.alloc(16, 0x5a);
const DUMMY_HASH = Buffer.alloc(32, 0xa5);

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
    throw new Error("SERVER_MASTER_KEY is missing or invalid.");
  }
  return Buffer.from(raw.trim(), "hex");
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

export function getAdminCodeFingerprint(): string | null {
  const stored = process.env.ADMIN_CODE_HASH?.trim();
  if (!stored) return null;
  return sha256Hex(`hs:otp-fingerprint:v1:${stored}`);
}

export interface AesGcmEnvelope {
  iv: string;
  ciphertext: string;
  tag: string;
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
  if (
    !env ||
    typeof env !== "object" ||
    typeof env.iv !== "string" ||
    typeof env.ciphertext !== "string" ||
    typeof env.tag !== "string"
  ) {
    throw new Error("Malformed AES-256-GCM envelope.");
  }
  const iv = Buffer.from(env.iv, "base64");
  const ciphertext = Buffer.from(env.ciphertext, "base64");
  const tag = Buffer.from(env.tag, "base64");
  if (iv.length !== 12 || tag.length !== 16 || ciphertext.length === 0) {
    throw new Error("Invalid AES-256-GCM parameters.");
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

export async function validateTimestampAndNonceDistributed(
  scope: string,
  timestampHeader: string | null,
  nonceHeader: string | null
): Promise<{
  ok: boolean;
  error?: string;
  timestamp: string;
  nonce: string;
}> {
  if (!timestampHeader || !nonceHeader) {
    return { ok: false, error: "Missing authentication timestamp or nonce.", timestamp: "", nonce: "" };
  }
  const cleanTs = timestampHeader.trim();
  const cleanNonce = nonceHeader.trim();
  if (!/^\d{13}$/.test(cleanTs)) {
    return { ok: false, error: "Invalid request timestamp format.", timestamp: "", nonce: "" };
  }
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(cleanNonce)) {
    return { ok: false, error: "Invalid request nonce format.", timestamp: "", nonce: "" };
  }
  const tsMs = Number(cleanTs);
  const now = Date.now();
  if (!Number.isFinite(tsMs) || Math.abs(now - tsMs) > TIMESTAMP_SKEW_MS) {
    return { ok: false, error: "Request timestamp outside allowed window.", timestamp: "", nonce: "" };
  }

  const replayKey = sha256Hex(`hs:nonce:${scope}:${cleanNonce}`);
  pruneMap(usedNoncesFast, now);
  if (usedNoncesFast.has(replayKey)) {
    return { ok: false, error: "Replay detected.", timestamp: "", nonce: "" };
  }
  usedNoncesFast.set(replayKey, now + TIMESTAMP_SKEW_MS * 2);

  // Distributed cross-instance atomic claim in Firestore
  const claimed = await claimSingleUseTokenAtomically("replays", replayKey, {
    scope,
    exp: now + TIMESTAMP_SKEW_MS * 2
  });
  if (!claimed) {
    return { ok: false, error: "Replay detected.", timestamp: "", nonce: "" };
  }

  return { ok: true, timestamp: cleanTs, nonce: cleanNonce };
}

export function checkFastRateLimit(bucketKey: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  if (rateBucketsFast.size > 5000) {
    for (const [k, v] of rateBucketsFast) {
      if (v.resetAt <= now) rateBucketsFast.delete(k);
    }
  }
  const cur = rateBucketsFast.get(bucketKey);
  if (!cur || cur.resetAt <= now) {
    rateBucketsFast.set(bucketKey, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (cur.count >= maxRequests) return false;
  cur.count += 1;
  return true;
}

export function getClientIpHash(req: Request): string {
  // Prefer Vercel's trusted edge header `x-vercel-forwarded-for` before generic `x-forwarded-for`
  const vercelIp = req.headers.get("x-vercel-forwarded-for");
  const realIp = req.headers.get("x-real-ip");
  const forwarded = req.headers.get("x-forwarded-for");
  const rawIp = (vercelIp || realIp || (forwarded ? forwarded.split(",")[0] : "") || "unknown")
    .trim()
    .slice(0, 80);
  return sha256Hex(`hs:ip-salt:v1:${rawIp}`);
}

export function assertStrictRequestSecurity(req: Request, requireOriginForStateChange: boolean): {
  ok: boolean;
  error?: string;
} {
  // 1. Custom anti-CSRF header check (blocks simple cross-site forms, sendBeacon, <img>, <script>, and direct URL bar loads)
  const xReq = req.headers.get("x-hs-requested-with");
  if (xReq !== REQUIRED_CUSTOM_HEADER) {
    return { ok: false, error: "Missing required security handshake header." };
  }

  // 2. Fetch Metadata check (modern browser defense-in-depth)
  const secFetchSite = req.headers.get("sec-fetch-site");
  if (secFetchSite && secFetchSite !== "same-origin") {
    return { ok: false, error: "Cross-site request blocked." };
  }

  // 3. Strict Origin / Referer host match
  const host = req.headers.get("host")?.trim().toLowerCase();
  if (!host) {
    return { ok: false, error: "Missing Host header." };
  }

  const origin = req.headers.get("origin");
  const referer = req.headers.get("referer");

  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== host) {
        return { ok: false, error: "Origin mismatch." };
      }
    } catch {
      return { ok: false, error: "Malformed Origin header." };
    }
  } else if (requireOriginForStateChange) {
    if (!referer) {
      return { ok: false, error: "Missing Origin header on state-changing request." };
    }
    try {
      if (new URL(referer).host.toLowerCase() !== host) {
        return { ok: false, error: "Referer mismatch." };
      }
    } catch {
      return { ok: false, error: "Malformed Referer header." };
    }
  }

  return { ok: true };
}

export class PayloadTooLargeError extends Error {
  constructor() {
    super("Request payload exceeds maximum allowed size.");
  }
}

export async function readBodyBounded(req: Request, maxBytes: number): Promise<string> {
  const contentLen = req.headers.get("content-length");
  if (contentLen && Number(contentLen) > maxBytes) {
    throw new PayloadTooLargeError();
  }
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new PayloadTooLargeError();
      }
      chunks.push(value);
    }
  }

  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(merged);
}

/**
 * Constant-time scrypt verification. Always performs a real scrypt computation even on format mismatch
 * so attackers gain zero timing oracle information.
 */
export function verifyAdminCodeConstantTime(candidate: unknown): boolean {
  const str = typeof candidate === "string" ? candidate : "";
  const formatValid = /^[A-Za-z0-9]{16}$/.test(str);
  const stored = process.env.ADMIN_CODE_HASH?.trim() || "";
  const parts = stored.split("$");

  let saltBuf = DUMMY_SALT;
  let expectedBuf = DUMMY_HASH;
  let configValid = false;

  if (
    parts.length === 3 &&
    parts[0] === "scrypt" &&
    /^[0-9a-fA-F]{32}$/.test(parts[1]) &&
    /^[0-9a-fA-F]{64}$/.test(parts[2])
  ) {
    saltBuf = Buffer.from(parts[1], "hex");
    expectedBuf = Buffer.from(parts[2], "hex");
    configValid = true;
  }

  const derived = crypto.scryptSync(formatValid ? str : "0000000000000000", saltBuf, 32, {
    N: 16384,
    r: 8,
    p: 1
  });
  const hashMatches = crypto.timingSafeEqual(expectedBuf, derived);
  return Boolean(formatValid && configValid && hashMatches);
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
  const challengeNonce = crypto.randomBytes(18).toString("base64url");
  const expiresAt = Date.now() + CHALLENGE_TTL_MS;

  const payload: SealedChallengePayload = { cid, nonce: challengeNonce, privJwk, exp: expiresAt };
  const sealed = aes256GcmEncrypt(JSON.stringify(payload), getMasterKey(), "hs:ecdh-challenge:v2");
  const challengeToken = Buffer.from(JSON.stringify(sealed), "utf8").toString("base64url");

  return { challengeToken, serverPublicKeyJwk, challengeNonce, expiresAt };
}

export async function consumeEcdhChallengeDistributed(challengeToken: string): Promise<SealedChallengePayload> {
  if (typeof challengeToken !== "string" || challengeToken.length > 4096) {
    throw new Error("Invalid challenge token.");
  }
  let env: AesGcmEnvelope;
  try {
    env = safeJsonParse<AesGcmEnvelope>(Buffer.from(challengeToken, "base64url").toString("utf8"));
  } catch {
    throw new Error("Invalid challenge encoding.");
  }
  const jsonText = aes256GcmDecrypt(env, getMasterKey(), "hs:ecdh-challenge:v2");
  const payload = safeJsonParse<SealedChallengePayload>(jsonText);
  const now = Date.now();
  if (!payload.cid || !/^[0-9a-f]{32}$/.test(payload.cid) || !payload.exp || payload.exp < now) {
    throw new Error("Challenge expired.");
  }

  const cidHash = sha256Hex(`hs:challenge:${payload.cid}`);
  pruneMap(usedChallengesFast, now);
  if (usedChallengesFast.has(cidHash)) {
    throw new Error("Challenge already consumed.");
  }
  usedChallengesFast.set(cidHash, payload.exp + 15000);

  const claimed = await claimSingleUseTokenAtomically("replays", cidHash, {
    scope: "ecdh_challenge",
    exp: payload.exp + 15000
  });
  if (!claimed) {
    throw new Error("Challenge already consumed.");
  }

  return payload;
}

export function validateClientP256PublicKeyJwk(jwk: unknown): JsonWebKey {
  if (!jwk || typeof jwk !== "object" || Array.isArray(jwk)) {
    throw new Error("Invalid client public key.");
  }
  const rec = jwk as Record<string, unknown>;
  // Forbid private scalar `d` and verify exact NIST P-256 curve parameters
  if (
    rec.kty !== "EC" ||
    rec.crv !== "P-256" ||
    "d" in rec ||
    typeof rec.x !== "string" ||
    typeof rec.y !== "string" ||
    !/^[A-Za-z0-9_-]{42,46}$/.test(rec.x) ||
    !/^[A-Za-z0-9_-]{42,46}$/.test(rec.y)
  ) {
    throw new Error("Malformed P-256 public key JWK.");
  }
  return { kty: "EC", crv: "P-256", x: rec.x, y: rec.y };
}

export function computeEcdhSharedSecret(serverPrivJwk: JsonWebKey, rawClientPubJwk: unknown): Buffer {
  const safePubJwk = validateClientP256PublicKeyJwk(rawClientPubJwk);
  const privKey = crypto.createPrivateKey({ key: serverPrivJwk as crypto.JsonWebKey, format: "jwk" });
  const pubKey = crypto.createPublicKey({ key: safePubJwk as crypto.JsonWebKey, format: "jwk" });
  return crypto.diffieHellman({ privateKey: privKey, publicKey: pubKey });
}

export interface AdminSessionPayload {
  role: "admin";
  sid: string;
  channelSecretB64: string;
  iat: number;
  exp: number;
}

export function createAdminSessionCookieValue(): {
  cookieValue: string;
  session: AdminSessionPayload;
  sidHashHex: string;
} {
  const nowSec = Math.floor(Date.now() / 1000);
  const sid = crypto.randomBytes(24).toString("hex");
  const session: AdminSessionPayload = {
    role: "admin",
    sid,
    channelSecretB64: crypto.randomBytes(32).toString("base64"),
    iat: nowSec,
    exp: nowSec + SESSION_TTL_SECONDS
  };
  const env = aes256GcmEncrypt(JSON.stringify(session), getMasterKey(), "hs:admin-session:v2");
  const cookieValue = Buffer.from(JSON.stringify(env), "utf8").toString("base64url");
  return { cookieValue, session, sidHashHex: sha256Hex(`hs:sid:v2:${sid}`) };
}

export function isHttpsRequest(req: Request): boolean {
  const proto = req.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim().toLowerCase() === "https";
  try {
    return new URL(req.url).protocol === "https:";
  } catch {
    return process.env.VERCEL === "1" || process.env.NODE_ENV === "production";
  }
}

export function parseCookieHeader(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader || cookieHeader.length > 16_384) return null;
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    if (k === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

export function readAdminSessionFromRequest(req: Request): {
  session: AdminSessionPayload;
  sidHashHex: string;
} | null {
  const cookieHeader = req.headers.get("cookie");
  const https = isHttpsRequest(req);
  const rawCookie = https
    ? parseCookieHeader(cookieHeader, PROD_SESSION_COOKIE)
    : parseCookieHeader(cookieHeader, DEV_SESSION_COOKIE) || parseCookieHeader(cookieHeader, PROD_SESSION_COOKIE);

  if (!rawCookie || rawCookie.length > 4096) return null;
  try {
    const env = safeJsonParse<AesGcmEnvelope>(Buffer.from(rawCookie, "base64url").toString("utf8"));
    const raw = aes256GcmDecrypt(env, getMasterKey(), "hs:admin-session:v2");
    const parsed = safeJsonParse<AdminSessionPayload>(raw);
    const nowSec = Math.floor(Date.now() / 1000);
    if (
      parsed.role !== "admin" ||
      typeof parsed.sid !== "string" ||
      !/^[0-9a-f]{48}$/.test(parsed.sid) ||
      typeof parsed.channelSecretB64 !== "string" ||
      typeof parsed.exp !== "number" ||
      parsed.exp <= nowSec
    ) {
      return null;
    }
    return {
      session: parsed,
      sidHashHex: sha256Hex(`hs:sid:v2:${parsed.sid}`)
    };
  } catch {
    return null;
  }
}

export function buildSessionCookieHeaders(req: Request, value: string, maxAgeSec: number): string[] {
  const https = isHttpsRequest(req);
  const expiresStr =
    maxAgeSec > 0
      ? new Date(Date.now() + maxAgeSec * 1000).toUTCString()
      : "Thu, 01 Jan 1970 00:00:00 GMT";
  if (https) {
    // __Host- prefix enforces Secure + Path=/ + no Domain attribute (blocks subdomain cookie injection)
    const primary = `${PROD_SESSION_COOKIE}=${encodeURIComponent(value)}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}; Expires=${expiresStr}`;
    if (maxAgeSec === 0) {
      return [
        primary,
        `${DEV_SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0; Expires=${expiresStr}`
      ];
    }
    return [primary];
  }
  return [`${DEV_SESSION_COOKIE}=${encodeURIComponent(value)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSec}; Expires=${expiresStr}`];
}

export const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  Pragma: "no-cache",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin"
};
