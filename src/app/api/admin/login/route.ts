import { NextResponse } from "next/server";
import {
  aes256GcmDecrypt,
  assertSameOrigin,
  buildSessionCookieHeader,
  checkRateLimit,
  computeEcdhSharedSecret,
  consumeEcdhChallenge,
  createAdminSessionCookieValue,
  deriveHkdfKeys,
  getClientIp,
  SECURITY_HEADERS,
  SESSION_TTL_SECONDS,
  validateTimestampAndNonce,
  verifyAdminCodeConstantTime,
  verifyRequestHmac,
  type AesGcmEnvelope
} from "@/lib/server/security";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  if (!assertSameOrigin(req)) {
    return NextResponse.json({ error: "Cross-origin request blocked." }, { status: 403, headers: SECURITY_HEADERS });
  }

  const ip = getClientIp(req);
  if (!checkRateLimit(`login:${ip}`, 8, 15 * 60 * 1000)) {
    return NextResponse.json(
      { error: "Too many failed attempts. Try again in 15 minutes." },
      { status: 429, headers: SECURITY_HEADERS }
    );
  }

  const tsNonce = validateTimestampAndNonce(req.headers.get("x-hs-timestamp"), req.headers.get("x-hs-nonce"));
  if (!tsNonce.ok) {
    return NextResponse.json({ error: tsNonce.error }, { status: 401, headers: SECURITY_HEADERS });
  }

  const providedSig = req.headers.get("x-hs-signature") || "";
  const rawBody = await req.text();
  if (rawBody.length > 16_384) {
    return NextResponse.json({ error: "Payload too large." }, { status: 413, headers: SECURITY_HEADERS });
  }

  let parsedBody: {
    challengeToken?: string;
    clientPublicKeyJwk?: JsonWebKey;
    encrypted?: AesGcmEnvelope;
  };
  try {
    parsedBody = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400, headers: SECURITY_HEADERS });
  }

  if (!parsedBody.challengeToken || !parsedBody.clientPublicKeyJwk || !parsedBody.encrypted) {
    return NextResponse.json({ error: "Missing encrypted handshake fields." }, { status: 400, headers: SECURITY_HEADERS });
  }

  try {
    const ch = consumeEcdhChallenge(parsedBody.challengeToken);
    const sharedSecret = computeEcdhSharedSecret(ch.privJwk, parsedBody.clientPublicKeyJwk);
    const { encKey, macKey } = deriveHkdfKeys(sharedSecret, `${ch.nonce}:${tsNonce.nonce}`, "hs:login:v1");

    const sigOk = verifyRequestHmac(
      macKey,
      "POST",
      "/api/admin/login",
      tsNonce.timestamp,
      tsNonce.nonce,
      rawBody,
      providedSig
    );
    if (!sigOk) {
      return NextResponse.json({ error: "Invalid HMAC-SHA256 request signature." }, { status: 401, headers: SECURITY_HEADERS });
    }

    const aad = `POST:/api/admin/login:${tsNonce.timestamp}:${tsNonce.nonce}`;
    const decryptedText = aes256GcmDecrypt(parsedBody.encrypted, encKey, aad);
    const inner = JSON.parse(decryptedText) as { code?: string };

    if (typeof inner.code !== "string" || !verifyAdminCodeConstantTime(inner.code)) {
      return NextResponse.json({ error: "Invalid 16-character cryptographic code." }, { status: 401, headers: SECURITY_HEADERS });
    }

    const { cookieValue, session } = createAdminSessionCookieValue();
    const res = NextResponse.json(
      { isAdmin: true, channelSecretB64: session.channelSecretB64 },
      { status: 200, headers: SECURITY_HEADERS }
    );
    res.headers.set("Set-Cookie", buildSessionCookieHeader(cookieValue, SESSION_TTL_SECONDS));
    return res;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : "Authentication verification failed.";
    return NextResponse.json({ error: msg }, { status: 401, headers: SECURITY_HEADERS });
  }
}
