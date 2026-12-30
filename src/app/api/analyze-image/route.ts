import { NextResponse } from "next/server";
import { verifyServerSideSessionActive } from "@/lib/server/firestoreAdmin";
import { analyzeWeaponImageBuffer } from "@/lib/server/ocrEngine";
import {
  assertStrictRequestSecurity,
  checkFastRateLimit,
  getClientIpHash,
  readAdminSessionFromRequest,
  SECURITY_HEADERS
} from "@/lib/server/security";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024; // 10 MB cap
let activeOcrJobs = 0;
const MAX_CONCURRENT_OCR = 2;

function hasValidRasterMagicBytes(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  // PNG
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return true;
  }
  // JPEG
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return true;
  }
  // WebP ("RIFF....WEBP")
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
  // BMP ("BM")
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) {
    return true;
  }
  return false;
}

export async function POST(req: Request) {
  const sec = assertStrictRequestSecurity(req, true);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.error }, { status: 403, headers: SECURITY_HEADERS });
  }

  // Strictly restrict OCR CPU compute to authenticated Admin sessions
  const parsedSession = readAdminSessionFromRequest(req);
  if (!parsedSession) {
    return NextResponse.json(
      { error: "Unauthorized: valid Admin session required for screenshot OCR." },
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
  if (!checkFastRateLimit(`ocr:${ipHash}`, 20, 60 * 1000)) {
    return NextResponse.json(
      { error: "Too many OCR requests. Wait a moment and try again." },
      { status: 429, headers: SECURITY_HEADERS }
    );
  }

  const contentLength = Number(req.headers.get("content-length") || "0");
  if (contentLength > MAX_UPLOAD_BYTES + 65_536) {
    return NextResponse.json(
      { error: "Screenshot exceeds 10 MB size limit." },
      { status: 413, headers: SECURITY_HEADERS }
    );
  }

  if (activeOcrJobs >= MAX_CONCURRENT_OCR) {
    return NextResponse.json(
      { error: "OCR worker is busy. Try again in a moment." },
      { status: 429, headers: SECURITY_HEADERS }
    );
  }

  activeOcrJobs += 1;
  try {
    const formData = await req.formData();
    const field = formData.get("image");
    if (!field || typeof field === "string") {
      return NextResponse.json(
        { error: "Screenshot image file is required." },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }

    if (field.size > MAX_UPLOAD_BYTES || field.size === 0) {
      return NextResponse.json(
        { error: "Screenshot must be non-empty and at most 10 MB." },
        { status: 413, headers: SECURITY_HEADERS }
      );
    }

    const arrayBuf = await field.arrayBuffer();
    const bytes = new Uint8Array(arrayBuf);
    if (!hasValidRasterMagicBytes(bytes)) {
      return NextResponse.json(
        { error: "Unsupported file format. Upload a valid PNG, JPEG, WebP, or BMP screenshot." },
        { status: 400, headers: SECURITY_HEADERS }
      );
    }

    const parsed = await analyzeWeaponImageBuffer(Buffer.from(arrayBuf));
    if (parsed.error && !parsed.name && parsed.dps === null && parsed.spread === null && parsed.startStuds === null) {
      return NextResponse.json({ error: parsed.error }, { status: 422, headers: SECURITY_HEADERS });
    }
    return NextResponse.json(parsed, { status: 200, headers: SECURITY_HEADERS });
  } catch (err: unknown) {
    console.error("analyze-image OCR failure:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Failed to process screenshot image." },
      { status: 500, headers: SECURITY_HEADERS }
    );
  } finally {
    activeOcrJobs = Math.max(0, activeOcrJobs - 1);
  }
}
