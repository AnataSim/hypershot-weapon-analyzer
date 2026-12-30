import { NextResponse } from "next/server";
import {
  assertStrictRequestSecurity,
  checkFastRateLimit,
  createEcdhChallenge,
  getClientIpHash,
  SECURITY_HEADERS
} from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const sec = assertStrictRequestSecurity(req, false);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.error }, { status: 403, headers: SECURITY_HEADERS });
  }

  const ipHash = getClientIpHash(req);
  if (!checkFastRateLimit(`ch:${ipHash}`, 20, 15 * 60 * 1000)) {
    return NextResponse.json(
      { error: "Too many handshake requests. Try again later." },
      { status: 429, headers: SECURITY_HEADERS }
    );
  }

  try {
    const challenge = createEcdhChallenge();
    return NextResponse.json(challenge, { status: 200, headers: SECURITY_HEADERS });
  } catch {
    return NextResponse.json(
      { error: "Security handshake unavailable." },
      { status: 503, headers: SECURITY_HEADERS }
    );
  }
}
