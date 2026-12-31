// Strict URL, CSS value, and JSON prototype-pollution sanitizers shared across UI and API.

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const PRIVATE_HOST_RE =
  /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|169\.254\.\d+\.\d+|0\.0\.0\.0|\[::1\]|::1)$/i;

const RASTER_DATA_URI_RE = /^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
const SAFE_RELATIVE_PATH_RE = /^\/[A-Za-z0-9._~:/?#@!$&*+,;=%-]+$/;
const UNSAFE_CSS_CHARS_RE = /['"()\\\r\n\t<>`]/;

export function sanitizeImageUrl(raw: unknown, allowRasterDataUri = false): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;

  if (allowRasterDataUri && trimmed.startsWith("data:")) {
    if (trimmed.length <= 750_000 && RASTER_DATA_URI_RE.test(trimmed)) {
      return trimmed;
    }
    return undefined;
  }

  if (trimmed.length > 2048 || UNSAFE_CSS_CHARS_RE.test(trimmed)) {
    return undefined;
  }

  // Root-relative asset path (reject protocol-relative //evil.com and path traversal ..)
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || trimmed.includes("..")) return undefined;
    return SAFE_RELATIVE_PATH_RE.test(trimmed) ? trimmed : undefined;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "https:") return undefined;
    if (PRIVATE_HOST_RE.test(parsed.hostname)) return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

const HSVALUES_IMAGE_PREFIX =
  "https://uepsjpdgejyqrnhysjkj.supabase.co/storage/v1/object/public/weapon-images/";

/**
 * Resolves any weapon image URL (raw hsvalues URL, cutout proxy path, or manual transparent data URI)
 * into a background-free, upscaled cutout image source safe for rendering.
 */
export function resolveCleanWeaponImageSrc(raw: unknown): string | undefined {
  const safe = sanitizeImageUrl(raw, true);
  if (!safe) return undefined;
  if (safe.startsWith(HSVALUES_IMAGE_PREFIX)) {
    return `/api/weapon-cutout?u=${encodeURIComponent(safe)}`;
  }
  return safe;
}

const SAFE_COLOR_HEX_RE = /^#[0-9a-fA-F]{3,8}$/;
const SAFE_GRADIENT_RE = /^linear-gradient\(\s*\d+deg(?:\s*,\s*#[0-9a-fA-F]{3,8}\s*(?:\d+%?)?)+\s*\)$/;

export function sanitizeTierColor(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const trimmed = raw.trim();
  if (trimmed.length > 180) return fallback;
  if (SAFE_COLOR_HEX_RE.test(trimmed) || SAFE_GRADIENT_RE.test(trimmed)) {
    return trimmed;
  }
  return fallback;
}

export function stripDangerousKeys<T>(val: T, depth = 0): T {
  if (depth > 12 || val === null || val === undefined) return val;
  if (Array.isArray(val)) {
    return val.map((item) => stripDangerousKeys(item, depth + 1)) as unknown as T;
  }
  if (typeof val === "object") {
    const clean: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(k)) continue;
      clean[k] = stripDangerousKeys(v, depth + 1);
    }
    return { ...clean } as T;
  }
  return val;
}

export function safeJsonParse<T = unknown>(raw: string): T {
  const parsed = JSON.parse(raw, (key, value) => {
    if (DANGEROUS_KEYS.has(key)) return undefined;
    return value;
  });
  return stripDangerousKeys(parsed) as T;
}
