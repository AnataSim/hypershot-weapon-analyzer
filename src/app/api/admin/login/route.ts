import { NextResponse } from "next/server";
import { safeJsonParse } from "@/lib/safeUrl";
import {
  aes256GcmDecrypt,
  assertStrictRequestSecurity,
  buildSessionCookieHeaders,
  checkFastRateLimit,
  computeEcdhSharedSecret,
  consumeEcdhChallengeDistributed,
  createAdminSessionCookieValue,
  deriveHkdfKeys,
  getAdminCodeFingerprint,
  getClientIpHash,
  PayloadTooLargeError,
  readBodyBounded,
  SECURITY_HEADERS,
  SESSION_TTL_SECONDS,
  validateTimestampAndNonceDistributed,
  verifyAdminCodeConstantTime,
  verifyRequestHmac,
  type AesGcmEnvelope
} from "@/lib/server/security";
import {
  checkDistributedLoginLockout,
  claimSingleUseTokenAtomically,
  clearDistributedLoginFailures,
  isCodeAlreadyConsumed,
  recordDistributedLoginFailure,
  registerActiveAdminSession
} from "@/lib/server/firestoreAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const sec = assertStrictRequestSecurity(req, true);
  if (!sec.ok) {
    return NextResponse.json({ error: sec.error }, { status: 403, headers: SECURITY_HEADERS });
  }

  const ipHash = getClientIpHash(req);
  if (!checkFastRateLimit(`login:${ipHash}`, 6, 15 * 60 * 1000)) {
    return NextResponse.json(
      { error: "Too many login attempts. Locked for 15 minutes." },
      { status: 429, headers: SECURITY_HEADERS }
    );
  }

  // Distributed cross-instance brute-force lockout check
  try {
    const lockout = await checkDistributedLoginLockout(ipHash);
    if (!lockout.allowed) {
      return NextResponse.json(
        { error: `Account login temporarily locked. Try again in ${lockout.retryAfterSec || 900}s.` },
        { status: 429, headers: SECURITY_HEADERS }
      );
    }
  } catch {
    return NextResponse.json(
      { error: "Security state verification unavailable." },
      { status: 503, headers: SECURITY_HEADERS }
    );
  }

  let rawBody: string;
  try {
    rawBody = await readBodyBounded(req, 16_384);
  } catch (err) {
    if (err instanceof PayloadTooLargeError) {
      return NextResponse.json({ error: "Payload too large." }, { status: 413, headers: SECURITY_HEADERS });
    }
    return NextResponse.json({ error: "Failed to read request body." }, { status: 400, headers: SECURITY_HEADERS });
  }

  const tsNonce = await validateTimestampAndNonceDistributed(
    "login",
    req.headers.get("x-hs-timestamp"),
    req.headers.get("x-hs-nonce")
  );
  if (!tsNonce.ok) {
    return NextResponse.json({ error: tsNonce.error }, { status: 401, headers: SECURITY_HEADERS });
  }

  const providedSig = req.headers.get("x-hs-signature") || "";

  let parsedBody: {
    challengeToken?: string;
    clientPublicKeyJwk?: unknown;
    encrypted?: AesGcmEnvelope;
  };
  try {
    parsedBody = safeJsonParse(rawBody);
  } catch {
    return NextResponse.json({ error: "Invalid JSON payload." }, { status: 400, headers: SECURITY_HEADERS });
  }

  if (!parsedBody.challengeToken || !parsedBody.clientPublicKeyJwk || !parsedBody.encrypted) {
    return NextResponse.json({ error: "Missing encrypted handshake fields." }, { status: 400, headers: SECURITY_HEADERS });
  }

  try {
    const ch = await consumeEcdhChallengeDistributed(parsedBody.challengeToken);
    const sharedSecret = computeEcdhSharedSecret(ch.privJwk, parsedBody.clientPublicKeyJwk);
    const { encKey, macKey } = deriveHkdfKeys(sharedSecret, `${ch.nonce}:${tsNonce.nonce}`, "hs:login:v2");
    sharedSecret.fill(0);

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
      await recordDistributedLoginFailure(ipHash).catch(() => {});
      return NextResponse.json({ error: "Invalid request authentication signature." }, { status: 401, headers: SECURITY_HEADERS });
    }

    const aad = `POST:/api/admin/login:${tsNonce.timestamp}:${tsNonce.nonce}`;
    const decryptedText = aes256GcmDecrypt(parsedBody.encrypted, encKey, aad);
    const inner = safeJsonParse<{ code?: unknown }>(decryptedText);

    const codeFingerprint = getAdminCodeFingerprint();
    if (!codeFingerprint) {
      return NextResponse.json({ error: "Admin authentication is not configured." }, { status: 503, headers: SECURITY_HEADERS });
    }

    // Always execute constant-time scrypt before branching on consumption state to prevent timing leaks
    const codeValid = verifyAdminCodeConstantTime(inner.code);
    const alreadyUsed = await isCodeAlreadyConsumed(codeFingerprint);

    if (!codeValid) {
      await recordDistributedLoginFailure(ipHash).catch(() => {});
      return NextResponse.json(
        { error: "Invalid or expired 16-character cryptographic code." },
        { status: 401, headers: SECURITY_HEADERS }
      );
    }

    if (alreadyUsed) {
      return NextResponse.json(
        { error: "This one-time cryptographic code has already been used and is now expired." },
        { status: 401, headers: SECURITY_HEADERS }
      );
    }

    // Atomically burn/expire this 16-char code globally across all serverless instances
    const { cookieValue, session, sidHashHex } = createAdminSessionCookieValue();
    const claimed = await claimSingleUseTokenAtomically("consumedCodes", codeFingerprint, {
      status: "consumed",
      consumedByIpHash: ipHash,
      sidHash: sidHashHex
    });

    if (!claimed) {
      return NextResponse.json(
        { error: "This one-time cryptographic code has already been used and is now expired." },
        { status: 401, headers: SECURITY_HEADERS }
      );
    }

    // Register active session server-side (invalidates any previous session cookie globally)
    await Promise.all([
      registerActiveAdminSession(sidHashHex, session.exp),
      clearDistributedLoginFailures(ipHash)
    ]);

    const res = NextResponse.json(
      {
        isAdmin: true,
        channelSecretB64: session.channelSecretB64,
        expiresAt: session.exp * 1000
      },
      { status: 200, headers: SECURITY_HEADERS }
    );
    for (const c of buildSessionCookieHeaders(req, cookieValue, SESSION_TTL_SECONDS)) {
      res.headers.append("Set-Cookie", c);
    }
    return res;
  } catch {
    await recordDistributedLoginFailure(ipHash).catch(() => {});
    return NextResponse.json(
      { error: "Authentication verification failed." },
      { status: 401, headers: SECURITY_HEADERS }
    );
  }
}
