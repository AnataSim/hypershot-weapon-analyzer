import { sanitizeImageUrl } from "@/lib/safeUrl";

export interface CatalogWeapon {
  name: string;
  rarity?: string | null;
  public_image_url?: string | null;
}

export interface CatalogMatch {
  entry: CatalogWeapon;
  confidence: number;
}

export interface WeaponImageResult {
  matchedName: string | null;
  rarity: string | null;
  imageUrl: string | null;
  confidence: number;
}

const HSVALUES_SUPABASE_URL = "https://uepsjpdgejyqrnhysjkj.supabase.co/rest/v1/weapons";
export const HSVALUES_HOST_MARKER = "uepsjpdgejyqrnhysjkj.supabase.co";
const HSVALUES_ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InVlcHNqcGRnZWp5cXJuaHlzamtqIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU0NDg0NTUsImV4cCI6MjA5MTAyNDQ1NX0.hS9Ls3E0D5IJQYDMdtdNDQZmsFsC73_3Q5VJgKfHx04";
const CATALOG_CACHE_TTL_MS = 30 * 60 * 1000;

let cachedCatalog: { expiresAt: number; items: CatalogWeapon[] } | null = null;

const PROTECTED_WEAPON_CLASSES = new Set([
  "ak", "ak47", "ar", "m16", "m60", "mp5", "p90", "uzi", "smg", "scar",
  "sniper", "shotgun", "shotty", "shorty", "rifle", "pistol", "revolver",
  "blaster", "repeater", "carbine", "bullpup", "minigun", "launcher",
  "railgun", "raygun", "crossbow", "bow", "sword", "greatsword",
  "shortsword", "katana", "karambit", "wakizashi", "knife", "balisong",
  "dagger", "cleaver", "scythe", "axe", "hammer", "mace", "flail",
  "spear", "trident", "staff", "wand", "fan", "fist", "claw", "knuckle",
  "kama", "shuriken", "blade", "breacher", "barrett", "luger", "deagle",
  "draco", "drum", "gun", "cannon", "tec9", "aa12", "rpg"
]);

function stripParentheticals(raw: string): string {
  let out = "";
  let depth = 0;
  for (const ch of raw) {
    if (ch === "(") {
      depth += 1;
      out += " ";
    } else if (ch === ")") {
      depth = Math.max(0, depth - 1);
      out += " ";
    } else if (depth === 0) {
      out += ch;
    }
  }
  return out;
}

const STEM_OVERRIDES: Record<string, string> = {
  scoped: "scope",
  hypercharger: "hypercharge",
  scrotched: "scorched",
  excecutioner: "executioner",
  sepctral: "spectral",
  pheonix: "phoenix",
  pumkin: "pumpkin",
  firey: "fiery",
  aks: "ak",
  mp5s: "mp5",
  p90s: "p90",
  m16s: "m16"
};

function canonicalStem(tok: string): string {
  if (tok in STEM_OVERRIDES) return STEM_OVERRIDES[tok];
  if (
    tok.length >= 4 &&
    tok.endsWith("s") &&
    !tok.endsWith("ss") &&
    !tok.endsWith("us") &&
    !tok.endsWith("is")
  ) {
    return tok.slice(0, -1);
  }
  return tok;
}

export function normalizeWeaponTokens(raw: string): string[] {
  const stripped = stripParentheticals(raw)
    .toLowerCase()
    .replace(/[\u2019\u2018`]/g, "'")
    .replace(/o'\s*lantern/g, "olantern")
    .replace(/'s(?![a-z0-9])/g, "");

  const rawParts = stripped
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  const merged: string[] = [];
  let idx = 0;
  while (idx < rawParts.length) {
    if (idx + 1 < rawParts.length) {
      const a = rawParts[idx];
      const b = rawParts[idx + 1];
      let combined: string | null = null;
      if (a === "t" && b === "rex") combined = "trex";
      else if (a === "aa" && b === "12") combined = "aa12";
      else if (a === "tec" && b === "9") combined = "tec9";
      else if (a === "mp" && (b === "5" || b === "5s")) combined = "mp5";
      else if (a === "m" && b === "16") combined = "m16";
      else if (a === "m" && b === "60") combined = "m60";
      else if (a === "ak" && b === "47") combined = "ak47";

      if (combined) {
        merged.push(combined);
        idx += 2;
        continue;
      }
    }
    merged.push(rawParts[idx]);
    idx += 1;
  }

  return merged
    .filter((t) => t !== "of" && t !== "the" && t !== "and")
    .map((t) => canonicalStem(t));
}

function damerauLevenshtein(a: string, b: string): number {
  if (a === b) return 0;
  const la = a.length;
  const lb = b.length;
  if (la === 0) return lb;
  if (lb === 0) return la;

  const width = lb + 1;
  const d = new Int32Array((la + 1) * width);
  for (let i = 0; i <= la; i++) d[i * width] = i;
  for (let j = 0; j <= lb; j++) d[j] = j;

  for (let i = 1; i <= la; i++) {
    for (let j = 1; j <= lb; j++) {
      const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
      let best = Math.min(
        d[(i - 1) * width + j] + 1,
        d[i * width + (j - 1)] + 1,
        d[(i - 1) * width + (j - 1)] + cost
      );
      if (
        i > 1 &&
        j > 1 &&
        a.charCodeAt(i - 1) === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === b.charCodeAt(j - 1)
      ) {
        best = Math.min(best, d[(i - 2) * width + (j - 2)] + 1);
      }
      d[i * width + j] = best;
    }
  }
  return d[la * width + lb];
}

function tokenSimilarity(a: string, b: string): number | null {
  if (a === b) return 1.0;
  if (PROTECTED_WEAPON_CLASSES.has(a) && PROTECTED_WEAPON_CLASSES.has(b)) return null;

  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen < 5) return null;
  if (a.charCodeAt(0) !== b.charCodeAt(0)) return null;

  const dist = damerauLevenshtein(a, b);
  if (dist === 1) return 1.0 - 1.0 / maxLen;
  if (minLen >= 8 && dist === 2) {
    const sim = 1.0 - 2.0 / maxLen;
    if (sim >= 0.77) return sim;
  }
  return null;
}

function bestBipartiteScore(qTokens: string[], cTokens: string[]): number | null {
  const n = qTokens.length;
  if (n === 0 || n !== cTokens.length) return null;

  let inOrderSum = 0;
  let inOrderOk = true;
  for (let i = 0; i < n; i++) {
    const s = tokenSimilarity(qTokens[i], cTokens[i]);
    if (s !== null) {
      inOrderSum += s;
    } else {
      inOrderOk = false;
      break;
    }
  }
  if (inOrderOk) return inOrderSum / n;
  if (n > 8) return null;

  const used = new Uint8Array(n);
  let best: number | null = null;

  function dfs(idx: number, acc: number) {
    if (idx === n) {
      const avg = acc / n - 0.005;
      if (best === null || avg > best) best = avg;
      return;
    }
    for (let j = 0; j < n; j++) {
      if (!used[j]) {
        const sim = tokenSimilarity(qTokens[idx], cTokens[j]);
        if (sim !== null) {
          used[j] = 1;
          dfs(idx + 1, acc + sim);
          used[j] = 0;
        }
      }
    }
  }

  dfs(0, 0);
  return best;
}

export function matchWeaponCatalog(rawQuery: string, catalog: CatalogWeapon[]): CatalogMatch | null {
  const trimmed = rawQuery.trim();
  if (trimmed.length < 2) return null;

  const lowerRaw = stripParentheticals(trimmed).trim().toLowerCase();
  const qTokens = normalizeWeaponTokens(trimmed);
  if (qTokens.length === 0) return null;

  let bestMatch: CatalogMatch | null = null;

  for (const entry of catalog) {
    const entryHasImg = Boolean(entry.public_image_url && entry.public_image_url.trim());

    if (entry.name.trim().toLowerCase() === lowerRaw) {
      const conf = entryHasImg ? 1.0 : 0.999;
      if (!bestMatch || conf > bestMatch.confidence) {
        bestMatch = { entry, confidence: conf };
      }
      continue;
    }

    const cTokens = normalizeWeaponTokens(entry.name);
    const rawScore = bestBipartiteScore(qTokens, cTokens);
    if (rawScore !== null && rawScore >= 0.86) {
      const score = entryHasImg ? Math.min(0.998, rawScore + 0.0001) : rawScore;
      if (!bestMatch || score > bestMatch.confidence) {
        bestMatch = { entry, confidence: score };
      }
    }
  }

  if (bestMatch) return bestMatch;

  // Unique colon-codename match (e.g. "Overdrive" -> "Project: OVERDRIVE")
  if (qTokens.length === 1 && qTokens[0].length >= 7) {
    const target = qTokens[0];
    const colonHits: CatalogWeapon[] = [];
    for (const entry of catalog) {
      const colonIdx = entry.name.indexOf(":");
      if (colonIdx >= 0) {
        const suffix = entry.name.slice(colonIdx + 1);
        const sToks = normalizeWeaponTokens(suffix);
        if (sToks.length === 1 && sToks[0] === target) {
          colonHits.push(entry);
        }
      }
    }
    if (colonHits.length === 1) {
      return { entry: colonHits[0], confidence: 0.95 };
    }
  }

  return null;
}

export async function loadHsvaluesCatalog(forceFresh = false): Promise<CatalogWeapon[]> {
  const now = Date.now();
  if (!forceFresh && cachedCatalog && now < cachedCatalog.expiresAt) {
    return cachedCatalog.items;
  }

  const url = `${HSVALUES_SUPABASE_URL}?select=name,rarity,public_image_url&order=name.asc&limit=2500`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(url, {
      method: "GET",
      headers: {
        apikey: HSVALUES_ANON_KEY,
        Authorization: `Bearer ${HSVALUES_ANON_KEY}`
      },
      cache: "no-store",
      signal: controller.signal
    });
    if (!res.ok) {
      throw new Error(`Upstream hsvalues catalog returned HTTP ${res.status}.`);
    }
    const rows = (await res.json()) as CatalogWeapon[];
    const items = Array.isArray(rows) ? rows : [];
    cachedCatalog = {
      expiresAt: now + CATALOG_CACHE_TTL_MS,
      items
    };
    return items;
  } finally {
    clearTimeout(timer);
  }
}

export function resolveSingleWeaponImage(rawName: string, catalog: CatalogWeapon[]): WeaponImageResult {
  const hit = matchWeaponCatalog(rawName, catalog);
  if (!hit) {
    return {
      matchedName: null,
      rarity: null,
      imageUrl: null,
      confidence: 0
    };
  }
  const rawSafeImg = sanitizeImageUrl(hit.entry.public_image_url, false) || null;
  const cutoutImg = rawSafeImg
    ? `/api/weapon-cutout?u=${encodeURIComponent(rawSafeImg)}`
    : null;
  return {
    matchedName: hit.entry.name,
    rarity: hit.entry.rarity || null,
    imageUrl: cutoutImg,
    confidence: Math.round(hit.confidence * 1000) / 1000
  };
}
