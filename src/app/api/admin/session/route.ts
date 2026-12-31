import { NextResponse } from "next/server";
import {
  assertStrictRequestSecurity,
  buildSessionCookieHeaders,
  readAdminSessionFromRequest,
  SECURITY_HEADERS
} from "@/lib/server/security";
import { verifyServerSideSessionActive } from "@/lib/server/firestoreAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const sec = assertStrictRequestSecurity(req, false);
  if (!sec.ok) {
    return NextResponse.json({ isAdmin: false }, { status: 403, headers: SECURITY_HEADERS });
  }

  const parsed = readAdminSessionFromRequest(req);
  if (!parsed) {
    return NextResponse.json({ isAdmin: false }, { status: 200, headers: SECURITY_HEADERS });
  }

  try {
    const active = await verifyServerSideSessionActive(parsed.sidHashHex, false);
    if (!active) {
      const res = NextResponse.json({ isAdmin: false }, { status: 200, headers: SECURITY_HEADERS });
      for (const c of buildSessionCookieHeaders(req, "", 0)) {
        res.headers.append("Set-Cookie", c);
      }
      return res;
    }
  } catch {
    return NextResponse.json({ isAdmin: false }, { status: 503, headers: SECURITY_HEADERS });
  }

  return NextResponse.json(
    {
      isAdmin: true,
      channelSecretB64: parsed.session.channelSecretB64,
      expiresAt: parsed.session.exp * 1000
    },
    { status: 200, headers: SECURITY_HEADERS }
  );
}
