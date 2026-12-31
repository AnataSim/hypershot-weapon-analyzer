import { NextResponse } from "next/server";
import { verifyServerSideSessionActive } from "@/lib/server/firestoreAdmin";
import {
  assertStrictRequestSecurity,
  checkFastRateLimit,
  getClientIpHash,
  readAdminSessionFromRequest,
  SECURITY_HEADERS
} from "@/lib/server/security";
import { convertWeaponImageToCleanCutout } from "@/lib/server/weaponCutoutEngine";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const ALLOWED_UPSTREAM_PREFIX =
  "https://uepsjpdgejyqrnhysjkj.supabase.co/storage/v1/object/public/weapon-images/";
const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

function hasValidRasterMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return true;
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return true;
  }
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return true;
  }
  return false;
}

/**
 * GET /api/weapon-cutout?u=<encoded-hsvalues-image-url>
 * Fetches an hsvalues weapon render, strips its black square box & edge artifacts,
 * upscales/sharpens to 384x384 HD transparent WebP, and caches at Vercel Edge CDN.
 */
export async function GET(req: Request) {
  const ipHash = getClientIpHash(req);
  if (!checkFastRateLimit(`cutget:${ipHash}`, 240, 60 * 1000)) {
    return NextResponse.json({ error: "Rate limit exceeded." }, { status: 429, headers: SECURITY_HEADERS });
  }

  const url = new URL(req.url);
  const upstream = (url.searchParams.get("u") || "").trim();
  if (!upstream.startsWith(ALLOWED_UPSTREAM_PREFIX) || upstream.length > 1024) {
    return NextResponse.json(
      { error: "Unsupported upstream image URL." },
      { status: 400, headers: SECURITY_HEADERS }
    );
  }

  let parsedUpstream: URL;
  try {
    parsedUpstream = new URL(upstream);
    if (
      parsedUpstream.protocol !== "https:" ||
      parsedUpstream.hostname !== "uepsjpdgejyqrnhysjkj.supabase.co"
    ) {
      return NextResponse.json({ error: "Disallowed upstream host." }, { status: 400, headers: SECURITY_HEADERS });
    }
  } catch {
    return NextResponse.json({ error: "Malformed upstream URL." }, { status: 400, headers: SECURITY_HEADERS });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12_000);
  try {
    const res = await fetch(parsedUpstream.toString(), {
      method: "GET",
      signal: controller.signal
    });
    if (!res.ok) {
      return NextResponse.json(
        { error: `Upstream image returned HTTP ${res.status}.` },
        { status: 502, headers: SECURITY_HEADERS }
      );
    }
    const arrayBuf = await res.arrayBuffer();
    if (arrayBuf.byteLength === 0 || arrayBuf.byteLength > MAX_UPLOAD_BYTES) {
      return NextResponse.json({ error: "Invalid upstream image size." }, { status: 502, headers: SECURITY_HEADERS });
    }

    const cutoutWebp = await convertWeaponImageToCleanCutout(Buffer.from(arrayBuf), "webp");
    return new NextResponse(new Uint8Array(cutoutWebp), {
      status: 200,
      headers: {
        "Content-Type": "image/webp",
        "Cache-Control": "public, max-age=604800, s-maxage=31536000, stale-while-revalidate=86400",
        "X-Content-Type-Options": "nosniff",
        "Cross-Origin-Resource-Policy": "same-origin"
      }
    });
  } catch (err: unknown) {
    console.error("GET /api/weapon-cutout error:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Failed to convert upstream weapon image." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * POST /api/weapon-cutout
 * Authenticated Admin endpoint for Manual Weapon Image conversion:
 * strips in-game HUD numbers (#16171, $5.00M), trait icons (1 2 1), and rarity border,
 * removes background to transparent alpha, and sharpens/upscales to 384x384 HD WebP.
 */
export async function POST(req: Request) {
  const sec = assertStrictRequestSecurity(req, true);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.error }, { status: 403, headers: SECURITY_HEADERS });
  }

  const parsedSession = readAdminSessionFromRequest(req);
  if (!parsedSession) {
    return NextResponse.json(
      { error: "Unauthorized: valid Admin session required." },
      { status: 401, headers: SECURITY_HEADERS }
    );
  }
  const active = await verifyServerSideSessionActive(parsedSession.sidHashHex, false).catch(() => false);
  if (!active) {
    return NextResponse.json(
      { error: "Session expired or revoked. Sign in again." },
      { status: 401, headers: SECURITY_HEADERS }
    );
  }

  const ipHash = getClientIpHash(req);
  if (!checkFastRateLimit(`cutpost:${ipHash}`, 30, 60 * 1000)) {
    return NextResponse.json(
      { error: "Too many image conversion requests. Wait a moment." },
      { status: 429, headers: SECURITY_HEADERS }
    );
  }

  try {
    const formData = await req.formData();
    const field = formData.get("image");
    if (!field || typeof field === "string") {
      return NextResponse.json({ error: "Weapon image file is required." }, { status: 400, headers: SECURITY_HEADERS });
    }
    if (field.size === 0 || field.size > MAX_UPLOAD_BYTES) {
      return NextResponse.json(
        { error: "Image must be non-empty and at most 10 MB." },
        { status: 413, headers: SECURITY_HEADERS }
      );
    }

    const arrayBuf = await field.arrayBuffer();
    const bytes = new Uint8Array(arrayBuf);
    if (!hasValidRasterMagicBytes(bytes)) {
      return NextResponse.json(
        { error: "Unsupported format. Upload a PNG, JPEG, WebP, or BMP weapon image." },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }

    const cutoutWebp = await convertWeaponImageToCleanCutout(Buffer.from(arrayBuf), "webp");
    const b64 = cutoutWebp.toString("base64");
    const dataUrl = `data:image/webp;base64,${b64}`;

    return NextResponse.json(
      {
        dataUrl,
        width: 384,
        height: 384,
        byteLength: cutoutWebp.byteLength
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
  } catch (err: unknown) {
    console.error("POST /api/weapon-cutout error:", err instanceof Error ? err.message : err);
    const msg = err instanceof Error ? err.message : "Failed to extract weapon cutout.";
    return NextResponse.json({ error: msg }, { status: 422, headers: SECURITY_HEADERS });
  }
}
