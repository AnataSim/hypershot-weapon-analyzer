import { NextResponse } from "next/server";
import {
  assertStrictRequestSecurity,
  buildSessionCookieHeaders,
  readAdminSessionFromRequest,
  SECURITY_HEADERS
} from "@/lib/server/security";
import {
  revokeActiveAdminSession,
  verifyServerSideSessionActive
} from "@/lib/server/firestoreAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const sec = assertStrictRequestSecurity(req, true);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.error }, { status: 403, headers: SECURITY_HEADERS });
  }

  const parsed = readAdminSessionFromRequest(req);
  if (parsed) {
    const isCurrent = await verifyServerSideSessionActive(parsed.sidHashHex, true).catch(() => false);
    if (isCurrent) {
      await revokeActiveAdminSession().catch(() => {});
    }
  }

  const res = NextResponse.json({ ok: true, isAdmin: false }, { status: 200, headers: SECURITY_HEADERS });
  for (const c of buildSessionCookieHeaders(req, "", 0)) {
    res.headers.append("Set-Cookie", c);
  }
  return res;
}
