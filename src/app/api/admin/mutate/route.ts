import { NextResponse } from "next/server";
import { DEFAULT_TIER_COLORS } from "@/lib/engine";
import {
  safeJsonParse,
  sanitizeImageUrl,
  sanitizeTierColor
} from "@/lib/safeUrl";
import {
  aes256GcmDecrypt,
  assertStrictRequestSecurity,
  checkFastRateLimit,
  deriveHkdfKeys,
  getClientIpHash,
  PayloadTooLargeError,
  readBodyBounded,
  readAdminSessionFromRequest,
  SECURITY_HEADERS,
  validateTimestampAndNonceDistributed,
  verifyRequestHmac,
  type AesGcmEnvelope
} from "@/lib/server/security";
import {
  adminBatchSetWeapons,
  adminDeleteDoc,
  adminSetDoc,
  assertSafeDocId,
  verifyServerSideSessionActive
} from "@/lib/server/firestoreAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUBLOADOUTS_BY_LOADOUT: Record<"Primary" | "Secondary", Set<string>> = {
  Primary: new Set(["Rifle", "SMG", "Shotgun", "Sniper", "Misc"]),
  Secondary: new Set(["Pistol", "Automatic", "Shotgun", "Misc"])
};

const ARCHETYPES_BY_LOADOUT: Record<"Primary" | "Secondary", Set<string>> = {
  Primary: new Set(["bow", "explosive", "semi_laser", "auto_laser", "shotgun", "minigun"]),
  Secondary: new Set(["drill", "raygun", "one_tap", "one_tap_spread", "thrower", "bomb"])
};

const VALID_RARITIES = new Set(["Secret", "Mythic", "Legendary", "Epic", "Rare", "Uncommon", "Common"]);
const VALID_FIRE_MODES = new Set(["Auto", "Semi", "Burst"]);
const VALID_PAGE_MODES = new Set(["Event", "Battlepass", "Bundle"]);
const VALID_THEMES = new Set(["glacier", "obsidian", "crimson", "cyber", "emerald", "solar"]);
const VALID_STAT_KEYS = ["dps", "body", "hs", "rps", "ammo", "half"] as const;
const VALID_CAL_STAT_KEYS = ["dps", "body", "hs", "rps", "ammo", "spread", "half"] as const;

function cleanText(val: unknown, maxLen: number): string {
  if (typeof val !== "string") return "";
  return val.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, maxLen);
}

function cleanOptNumber(val: unknown, min: number, max: number): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = typeof val === "number" ? val : Number(val);
  if (!Number.isFinite(n) || n < min || n > max) return null;
  return n;
}

function sanitizeStatsMap(raw: unknown): Record<string, number | null> {
  const src = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out: Record<string, number | null> = {};
  for (const k of VALID_STAT_KEYS) {
    if (k in src) {
      const rawVal = src[k];
      if (
        k === "ammo" &&
        (rawVal === -1 ||
          (typeof rawVal === "string" && /^(?:inf(?:inite)?|-1|\u221e)$/i.test(rawVal.trim())))
      ) {
        out[k] = -1;
      } else {
        out[k] = cleanOptNumber(rawVal, 0, 1_000_000);
      }
    }
  }
  return out;
}

function sanitizeSpreadValue(raw: unknown): number[] | number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw) || raw < 0 || raw > 8) {
      throw new Error("Spread number must be between 0 and 8.");
    }
    return raw;
  }
  if (Array.isArray(raw)) {
    if (raw.length !== 10) {
      throw new Error("Spread bar array must have exactly 10 values.");
    }
    return raw.map((item) => {
      const n = typeof item === "number" ? item : Number(item);
      if (!Number.isFinite(n) || n < 0 || n > 8) {
        throw new Error("Each spread bar must be between 0 and 8.");
      }
      return n;
    });
  }
  throw new Error("Invalid spread format.");
}

function sanitizeFalloff(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const f = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {
    enabled: f.enabled !== false
  };
  const sStart = cleanOptNumber(f.startStuds, 0, 10_000);
  const sEnd = cleanOptNumber(f.endStuds, 1, 10_000);
  const mPct = cleanOptNumber(f.minDamagePct, 1, 100);
  if (sStart !== null) out.startStuds = sStart;
  if (sEnd !== null) out.endStuds = sEnd;
  if (mPct !== null) out.minDamagePct = mPct;
  const note = cleanText(f.note, 240);
  if (note) out.note = note;

  if (f.afterStats && typeof f.afterStats === "object" && !Array.isArray(f.afterStats)) {
    const asSrc = f.afterStats as Record<string, unknown>;
    const afterStats: Record<string, number> = {};
    for (const k of ["dps", "body", "hs", "rps", "ammo"] as const) {
      const v = cleanOptNumber(asSrc[k], 0, 1_000_000);
      if (v !== null) afterStats[k] = v;
    }
    out.afterStats = afterStats;
  }
  return out;
}

function sanitizeWeaponRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Weapon payload must be an object.");
  }
  const w = raw as Record<string, unknown>;
  const id = assertSafeDocId(String(w.id || ""));
  const name = cleanText(w.name, 140);
  if (!name) throw new Error("Weapon name is required.");

  const loadout: "Primary" | "Secondary" = w.loadout === "Secondary" ? "Secondary" : w.loadout === "Primary" ? "Primary" : (() => {
    throw new Error("Invalid loadout.");
  })();

  const subloadout = cleanText(w.subloadout, 40);
  if (!SUBLOADOUTS_BY_LOADOUT[loadout].has(subloadout)) {
    throw new Error("Invalid sub-loadout for selected loadout.");
  }

  const out: Record<string, unknown> = {
    id,
    name,
    loadout,
    subloadout,
    limited: Boolean(w.limited),
    stats: sanitizeStatsMap(w.stats),
    spread: sanitizeSpreadValue(w.spread),
    falloff: sanitizeFalloff(w.falloff)
  };

  const img = sanitizeImageUrl(w.imageUrl, false);
  if (img) out.imageUrl = img;

  if (typeof w.fireMode === "string" && VALID_FIRE_MODES.has(w.fireMode)) {
    out.fireMode = w.fireMode;
  } else {
    out.fireMode = "Auto";
  }

  if (subloadout === "Misc" && typeof w.miscSubtype === "string" && ARCHETYPES_BY_LOADOUT[loadout].has(w.miscSubtype)) {
    out.miscSubtype = w.miscSubtype;
  }

  if (typeof w.rarity === "string" && VALID_RARITIES.has(w.rarity)) {
    out.rarity = w.rarity;
  }

  const optStrings: Array<[string, number]> = [
    ["obtainable", 160],
    ["event", 140],
    ["pageId", 128],
    ["p2wTier", 60],
    ["similarity", 240],
    ["reason", 2000],
    ["reviewerTier", 20],
    ["manualTier", 20]
  ];
  for (const [field, maxL] of optStrings) {
    if (field in w && w[field] !== undefined && w[field] !== null) {
      const cleaned = field === "pageId" && cleanText(w[field], maxL)
        ? assertSafeDocId(cleanText(w[field], maxL))
        : cleanText(w[field], maxL);
      out[field] = cleaned;
    }
  }

  if ("reviewerPerfection" in w) {
    out.reviewerPerfection = cleanOptNumber(w.reviewerPerfection, 0, 100);
  }

  const buffs = Math.max(0, Math.min(10000, Math.trunc(Number(w.buffCount) || 0)));
  const nerfs = Math.max(0, Math.min(10000, Math.trunc(Number(w.nerfCount) || 0)));
  out.buffCount = buffs;
  out.nerfCount = nerfs;
  out.lastBalanceType = w.lastBalanceType === "buff" || w.lastBalanceType === "nerf" ? w.lastBalanceType : null;

  if (Array.isArray(w.balanceHistory)) {
    out.balanceHistory = w.balanceHistory.slice(0, 100).map((entry, idx) => {
      const e = entry && typeof entry === "object" ? (entry as Record<string, unknown>) : {};
      const item: Record<string, unknown> = {
        id: cleanText(e.id, 64) || `bal-${idx}`,
        type: e.type === "buff" ? "buff" : "nerf",
        date: cleanText(e.date, 40) || new Date().toISOString(),
        prevStats: sanitizeStatsMap(e.prevStats),
        newStats: sanitizeStatsMap(e.newStats),
        prevSpread: sanitizeSpreadValue(e.prevSpread ?? null),
        newSpread: sanitizeSpreadValue(e.newSpread ?? null)
      };
      const note = cleanText(e.note, 240);
      if (note) item.note = note;
      const pf = sanitizeFalloff(e.prevFalloff);
      if (pf) item.prevFalloff = pf;
      const nf = sanitizeFalloff(e.newFalloff);
      if (nf) item.newFalloff = nf;
      return item;
    });
  } else {
    out.balanceHistory = [];
  }

  return out;
}

function sanitizeTemplatePageRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Template page payload must be an object.");
  }
  const p = raw as Record<string, unknown>;
  const id = assertSafeDocId(String(p.id || ""));
  const name = cleanText(p.name, 120);
  if (!name) throw new Error("Template page name is required.");

  const mode = typeof p.mode === "string" && VALID_PAGE_MODES.has(p.mode) ? p.mode : "Event";
  const themePreset = typeof p.themePreset === "string" && VALID_THEMES.has(p.themePreset) ? p.themePreset : "obsidian";

  const out: Record<string, unknown> = {
    id,
    name,
    mode,
    themePreset
  };

  const subtitle = cleanText(p.subtitle, 300);
  if (subtitle) out.subtitle = subtitle;
  const worthNote = cleanText(p.worthNote, 1000);
  if (worthNote) out.worthNote = worthNote;
  if (typeof p.builtIn === "boolean") out.builtIn = p.builtIn;

  if (p.bannerImage) {
    const safeBanner = sanitizeImageUrl(p.bannerImage, true);
    if (!safeBanner) {
      throw new Error("Invalid banner image URL or unsupported image format.");
    }
    out.bannerImage = safeBanner;
  }

  return out;
}

function sanitizeCalibrationRecord(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Calibration payload must be an object.");
  }
  const c = raw as Record<string, unknown>;
  const VALID_KEY_RE = /^(Primary|Secondary):[A-Za-z_]{2,32}(?::[a-z_]{2,32})?$/;

  const thresholds: Record<string, Record<string, number[]>> = {};
  if (c.thresholds && typeof c.thresholds === "object" && !Array.isArray(c.thresholds)) {
    for (const [subK, statMap] of Object.entries(c.thresholds as Record<string, unknown>).slice(0, 48)) {
      if (!VALID_KEY_RE.test(subK) || !statMap || typeof statMap !== "object") continue;
      const cleanMap: Record<string, number[]> = {};
      for (const sk of VALID_CAL_STAT_KEYS) {
        const arr = (statMap as Record<string, unknown>)[sk];
        if (Array.isArray(arr) && arr.length === 10) {
          const nums = arr.map((v) => Number(v));
          if (nums.every((n) => Number.isFinite(n) && Math.abs(n) <= 1_000_000)) {
            cleanMap[sk] = nums;
          }
        }
      }
      thresholds[subK] = cleanMap;
    }
  }

  const weights: Record<string, Record<string, number>> = {};
  if (c.weights && typeof c.weights === "object" && !Array.isArray(c.weights)) {
    for (const [subK, wtMap] of Object.entries(c.weights as Record<string, unknown>).slice(0, 48)) {
      if (!VALID_KEY_RE.test(subK) || !wtMap || typeof wtMap !== "object") continue;
      const cleanWt: Record<string, number> = {};
      for (const sk of VALID_CAL_STAT_KEYS) {
        const n = Number((wtMap as Record<string, unknown>)[sk]);
        if (Number.isFinite(n) && n >= 0 && n <= 1000) {
          cleanWt[sk] = n;
        }
      }
      weights[subK] = cleanWt;
    }
  }

  const tierColors: Record<string, string> = {};
  const srcColors =
    c.tierColors && typeof c.tierColors === "object" && !Array.isArray(c.tierColors)
      ? (c.tierColors as Record<string, unknown>)
      : {};
  for (const [tier, defColor] of Object.entries(DEFAULT_TIER_COLORS)) {
    tierColors[tier] = sanitizeTierColor(srcColors[tier], defColor);
  }

  const conflicts: Record<string, Record<string, boolean>> = {};
  if (c.conflicts && typeof c.conflicts === "object" && !Array.isArray(c.conflicts)) {
    for (const [subK, cfMap] of Object.entries(c.conflicts as Record<string, unknown>).slice(0, 48)) {
      if (!VALID_KEY_RE.test(subK) || !cfMap || typeof cfMap !== "object") continue;
      const cleanCf: Record<string, boolean> = {};
      for (const sk of VALID_CAL_STAT_KEYS) {
        if ((cfMap as Record<string, unknown>)[sk] === true) {
          cleanCf[sk] = true;
        }
      }
      conflicts[subK] = cleanCf;
    }
  }

  return {
    thresholds,
    weights,
    tierColors,
    halfDirection: c.halfDirection === "larger_better" ? "larger_better" : "smaller_better",
    conflicts,
    thresholdVersion: Math.max(1, Math.min(10000, Math.trunc(Number(c.thresholdVersion) || 6)))
  };
}

export async function POST(req: Request) {
  const sec = assertStrictRequestSecurity(req, true);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.error }, { status: 403, headers: SECURITY_HEADERS });
  }

  const ipHash = getClientIpHash(req);
  if (!checkFastRateLimit(`mut:${ipHash}`, 90, 60 * 1000)) {
    return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429, headers: SECURITY_HEADERS });
  }

  // 1. Verify HttpOnly AES-256-GCM sealed Admin Session Cookie + live server-side revocation state
  const parsedSession = readAdminSessionFromRequest(req);
  if (!parsedSession) {
    return NextResponse.json({ error: "Unauthorized: valid Admin session required." }, { status: 401, headers: SECURITY_HEADERS });
  }

  const active = await verifyServerSideSessionActive(parsedSession.sidHashHex, true).catch(() => false);
  if (!active) {
    return NextResponse.json({ error: "Session expired or revoked. Sign in again." }, { status: 401, headers: SECURITY_HEADERS });
  }

  // 2. Bounded streaming body read (protects serverless memory before buffering)
  let rawBody: string;
  try {
    rawBody = await readBodyBounded(req, 1_200_000);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json({ error: "Payload exceeds maximum size." }, { status: 413, headers: SECURITY_HEADERS });
    }
    return NextResponse.json({ error: "Failed to read request body." }, { status: 400, headers: SECURITY_HEADERS });
  }

  // 3. Distributed Replay Protection: Timestamp skew +/- 60s + globally atomic single-use Nonce
  const tsNonce = await validateTimestampAndNonceDistributed(
    "mutate",
    req.headers.get("x-hs-timestamp"),
    req.headers.get("x-hs-nonce")
  );
  if (!tsNonce.ok) {
    return NextResponse.json({ error: tsNonce.error }, { status: 401, headers: SECURITY_HEADERS });
  }

  const providedSig = req.headers.get("x-hs-signature") || "";

  // 4. Derive per-request ephemeral AES-256-GCM + HMAC-SHA256 keys from session channelSecret + nonce
  const channelSecret = Buffer.from(parsedSession.session.channelSecretB64, "base64");
  const { encKey, macKey } = deriveHkdfKeys(channelSecret, tsNonce.nonce, "hs:mutate:v2");

  // 5. Verify HMAC-SHA256 Request Signature (constant-time)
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
    wrapper = safeJsonParse(rawBody);
  } catch {
    return NextResponse.json({ error: "Malformed request body." }, { status: 400, headers: SECURITY_HEADERS });
  }
  if (!wrapper.encrypted) {
    return NextResponse.json({ error: "Missing AES-256-GCM encrypted payload." }, { status: 400, headers: SECURITY_HEADERS });
  }

  // 6. Decrypt AES-256-GCM payload with AAD bound to HTTP method + path + timestamp + nonce
  let decrypted: { action?: string; payload?: unknown };
  try {
    const aad = `POST:/api/admin/mutate:${tsNonce.timestamp}:${tsNonce.nonce}`;
    const plaintext = aes256GcmDecrypt(wrapper.encrypted, encKey, aad);
    decrypted = safeJsonParse(plaintext);
  } catch {
    return NextResponse.json({ error: "AES-256-GCM payload decryption or integrity check failed." }, { status: 400, headers: SECURITY_HEADERS });
  }

  try {
    switch (decrypted.action) {
      case "saveWeapon": {
        const cleanWeapon = sanitizeWeaponRecord(decrypted.payload);
        await adminSetDoc("weapons", String(cleanWeapon.id), cleanWeapon);
        break;
      }
      case "saveWeaponsBatch": {
        const list = decrypted.payload;
        if (!Array.isArray(list) || list.length === 0 || list.length > 500) {
          return NextResponse.json({ error: "Invalid weapon batch size (1-500)." }, { status: 400, headers: SECURITY_HEADERS });
        }
        const cleaned = list.map((item) => sanitizeWeaponRecord(item));
        await adminBatchSetWeapons(cleaned);
        break;
      }
      case "deleteWeapon": {
        const id = assertSafeDocId(String((decrypted.payload as { id?: string })?.id || ""));
        await adminDeleteDoc("weapons", id);
        break;
      }
      case "saveTemplatePage": {
        const cleanPage = sanitizeTemplatePageRecord(decrypted.payload);
        await adminSetDoc("templatePages", String(cleanPage.id), cleanPage);
        break;
      }
      case "deleteTemplatePage": {
        const id = assertSafeDocId(String((decrypted.payload as { id?: string })?.id || ""));
        if (id === "christmas-event") {
          return NextResponse.json({ error: "Built-in template page cannot be deleted." }, { status: 400, headers: SECURITY_HEADERS });
        }
        await adminDeleteDoc("templatePages", id);
        break;
      }
      case "saveCalibration": {
        const cleanCal = sanitizeCalibrationRecord(decrypted.payload);
        await adminSetDoc("appConfig", "calibration", cleanCal);
        break;
      }
      default:
        return NextResponse.json({ error: "Unsupported mutation action." }, { status: 400, headers: SECURITY_HEADERS });
    }

    return NextResponse.json({ ok: true }, { status: 200, headers: SECURITY_HEADERS });
  } catch (err: unknown) {
    const safeMsg = err instanceof Error ? err.message : "Invalid mutation request.";
    return NextResponse.json({ error: safeMsg }, { status: 400, headers: SECURITY_HEADERS });
  }
}
