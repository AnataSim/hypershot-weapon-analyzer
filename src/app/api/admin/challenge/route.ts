import { NextResponse } from "next/server";
import {
  checkRateLimit,
  createEcdhChallenge,
  getClientIp,
  SECURITY_HEADERS
} from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const ip = getClientIp(req);
  if (!checkRateLimit(`ch:${ip}`, 20, 15 * 60 * 1000)) {
    return NextResponse.json(
      { error: "Too many handshake requests. Try again later." },
      { status: 429, headers: SECURITY_HEADERS }
    );
  }

  try {
    const challenge = createEcdhChallenge();
    return NextResponse.json(challenge, { status: 200, headers: SECURITY_HEADERS });
  } catch (err: unknown) {
    console.error("Challenge generation error:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Security handshake unavailable." },
      { status: 503, headers: SECURITY_HEADERS }
    );
  }
}
