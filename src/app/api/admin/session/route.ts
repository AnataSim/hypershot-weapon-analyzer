import { NextResponse } from "next/server";
import {
  parseCookieHeader,
  readAdminSessionFromCookie,
  SECURITY_HEADERS,
  SESSION_COOKIE_NAME
} from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const cookieVal = parseCookieHeader(req.headers.get("cookie"), SESSION_COOKIE_NAME);
  const session = readAdminSessionFromCookie(cookieVal);
  if (!session) {
    return NextResponse.json({ isAdmin: false }, { status: 200, headers: SECURITY_HEADERS });
  }
  return NextResponse.json(
    { isAdmin: true, channelSecretB64: session.channelSecretB64 },
    { status: 200, headers: SECURITY_HEADERS }
  );
}
