import { NextResponse } from "next/server";
import {
  aes256GcmDecrypt,
  assertSameOrigin,
  checkRateLimit,
  deriveHkdfKeys,
  getClientIp,
  parseCookieHeader,
  readAdminSessionFromCookie,
  SECURITY_HEADERS,
  SESSION_COOKIE_NAME,
  validateTimestampAndNonce,
  verifyRequestHmac,
  type AesGcmEnvelope
} from "@/lib/server/security";
import {
  adminBatchSetWeapons,
  adminDeleteDoc,
  adminSetDoc
} from "@/lib/server/firestoreAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const ALLOWED_WEAPON_KEYS = new Set([
  "id", "name", "imageUrl", "loadout", "subloadout", "fireMode",
  "miscSubtype", "rarity", "obtainable", "event", "pageId", "limited",
  "stats", "spread", "p2wTier", "similarity", "reason", "reviewerTier",
  "reviewerPerfection", "manualTier", "falloff", "buffCount", "nerfCount",
  "lastBalanceType", "balanceHistory", "updatedAt"
]);

const ALLOWED_PAGE_KEYS = new Set([
  "id", "name", "mode", "themePreset", "subtitle",
  "worthNote", "builtIn", "bannerImage", "updatedAt"
]);

const ALLOWED_CAL_KEYS = new Set([
  "thresholds", "weights", "tierColors", "halfDirection",
  "conflicts", "thresholdVersion", "updatedAt"
]);

function pickKeys(obj: Record<string, unknown>, allowed: Set<string>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (allowed.has(k) && v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

export async function POST(req: Request) {
  if (!assertSameOrigin(req)) {
    return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403, headers: SECURITY_HEADERS });
  }

  const ip = getClientIp(req);
  if (!checkRateLimit(`mut:${ip}`, 90, 60 * 1000)) {
    return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429, headers: SECURITY_HEADERS });
  }

  // 1. Verify HttpOnly AES-256-GCM sealed Admin Session Cookie
  const cookieVal = parseCookieHeader(req.headers.get("cookie"), SESSION_COOKIE_NAME);
  const session = readAdminSessionFromCookie(cookieVal);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized: valid Admin session required." }, { status: 401, headers: SECURITY_HEADERS });
  }

  // 2. Replay protection: Timestamp skew +/- 60s + single-use Nonce
  const tsNonce = validateTimestampAndNonce(req.headers.get("x-hs-timestamp"), req.headers.get("x-hs-nonce"));
  if (!tsNonce.ok) {
    return NextResponse.json({ error: tsNonce.error }, { status: 401, headers: SECURITY_HEADERS });
  }

  const providedSig = req.headers.get("x-hs-signature") || "";
  const rawBody = await req.text();
  if (rawBody.length > 1_200_000) {
    return NextResponse.json({ error: "Payload exceeds maximum size." }, { status: 413, headers: SECURITY_HEADERS });
  }

  // 3. Derive per-request ephemeral AES-256-GCM + HMAC-SHA256 keys from session channelSecret + nonce
  const channelSecret = Buffer.from(session.channelSecretB64, "base64");
  const { encKey, macKey } = deriveHkdfKeys(channelSecret, tsNonce.nonce, "hs:mutate:v1");

  // 4. Verify HMAC-SHA256 Request Signature (constant-time)
  const sigOk = verifyRequestHmac(
    macKey,
    "POST",
    "/api/admin/mutate",
    tsNonce.timestamp,
    tsNonce.nonce,
    rawBody,
    providedSig
  );
  if (!sigOk) {
    return NextResponse.json({ error: "HMAC-SHA256 signature verification failed." }, { status: 401, headers: SECURITY_HEADERS });
  }

  let wrapper: { encrypted?: AesGcmEnvelope };
  try {
    wrapper = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Malformed request body." }, { status: 400, headers: SECURITY_HEADERS });
  }
  if (!wrapper.encrypted) {
    return NextResponse.json({ error: "Missing AES-256-GCM encrypted payload." }, { status: 400, headers: SECURITY_HEADERS });
  }

  // 5. Decrypt AES-256-GCM payload with AAD bound to HTTP method + path + timestamp + nonce
  let decrypted: { action?: string; payload?: unknown };
  try {
    const aad = `POST:/api/admin/mutate:${tsNonce.timestamp}:${tsNonce.nonce}`;
    const plaintext = aes256GcmDecrypt(wrapper.encrypted, encKey, aad);
    decrypted = JSON.parse(plaintext);
  } catch {
    return NextResponse.json({ error: "AES-256-GCM payload decryption or integrity check failed." }, { status: 400, headers: SECURITY_HEADERS });
  }

  try {
    switch (decrypted.action) {
      case "saveWeapon": {
        const raw = decrypted.payload as Record<string, unknown>;
        if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id) {
          return NextResponse.json({ error: "Invalid weapon payload." }, { status: 400, headers: SECURITY_HEADERS });
        }
        await adminSetDoc("weapons", raw.id, pickKeys(raw, ALLOWED_WEAPON_KEYS));
        break;
      }
      case "saveWeaponsBatch": {
        const list = decrypted.payload as Record<string, unknown>[];
        if (!Array.isArray(list) || list.length > 500) {
          return NextResponse.json({ error: "Invalid weapon batch payload." }, { status: 400, headers: SECURITY_HEADERS });
        }
        const cleaned = list
          .filter((item) => item && typeof item === "object" && typeof item.id === "string" && item.id)
          .map((item) => pickKeys(item, ALLOWED_WEAPON_KEYS));
        await adminBatchSetWeapons(cleaned);
        break;
      }
      case "deleteWeapon": {
        const id = String((decrypted.payload as { id?: string })?.id || "");
        if (!id) {
          return NextResponse.json({ error: "Missing weapon id." }, { status: 400, headers: SECURITY_HEADERS });
        }
        await adminDeleteDoc("weapons", id);
        break;
      }
      case "saveTemplatePage": {
        const raw = decrypted.payload as Record<string, unknown>;
        if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id) {
          return NextResponse.json({ error: "Invalid template page payload." }, { status: 400, headers: SECURITY_HEADERS });
        }
        await adminSetDoc("templatePages", raw.id, pickKeys(raw, ALLOWED_PAGE_KEYS));
        break;
      }
      case "deleteTemplatePage": {
        const id = String((decrypted.payload as { id?: string })?.id || "");
        if (!id) {
          return NextResponse.json({ error: "Missing template page id." }, { status: 400, headers: SECURITY_HEADERS });
        }
        await adminDeleteDoc("templatePages", id);
        break;
      }
      case "saveCalibration": {
        const raw = decrypted.payload as Record<string, unknown>;
        if (!raw || typeof raw !== "object") {
          return NextResponse.json({ error: "Invalid calibration payload." }, { status: 400, headers: SECURITY_HEADERS });
        }
        await adminSetDoc("appConfig", "calibration", pickKeys(raw, ALLOWED_CAL_KEYS));
        break;
      }
      default:
        return NextResponse.json({ error: "Unsupported mutation action." }, { status: 400, headers: SECURITY_HEADERS });
    }

    return NextResponse.json({ ok: true }, { status: 200, headers: SECURITY_HEADERS });
  } catch (err: unknown) {
    console.error("Admin mutate error:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "Failed to persist change." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  }
}
