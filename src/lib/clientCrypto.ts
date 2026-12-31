// Browser-side Web Crypto API (ECDH P-256 + HKDF-SHA256 + AES-256-GCM + HMAC-SHA256).
// Zero secrets or keys are hardcoded here; session channel secret stays solely in JS module memory.

let activeChannelSecretBytes: Uint8Array | null = null;
const CUSTOM_SECURITY_HEADER = "Hypershot-WebCrypto";

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomNonce(): string {
  const raw = new Uint8Array(18); // 24 base64url chars (144-bit CSPRNG nonce)
  crypto.getRandomValues(raw);
  return bytesToBase64(raw).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function toArrayBuffer(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bytesToHex(new Uint8Array(digest));
}

async function deriveChannelKeys(
  ikmBytes: Uint8Array,
  saltStr: string,
  context: string
): Promise<{ encKey: CryptoKey; macKey: CryptoKey }> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey("raw", toArrayBuffer(ikmBytes), "HKDF", false, ["deriveKey"]);
  const salt = enc.encode(saltStr);

  const encKey = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: enc.encode(`${context}:aes-256-gcm`) },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"]
  );

  const macKey = await crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: enc.encode(`${context}:hmac-sha256`) },
    baseKey,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"]
  );

  return { encKey, macKey };
}

async function encryptAes256Gcm(
  plaintext: string,
  encKey: CryptoKey,
  aad: string
): Promise<{ iv: string; ciphertext: string; tag: string }> {
  const enc = new TextEncoder();
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encryptedBuf = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: enc.encode(aad), tagLength: 128 },
    encKey,
    enc.encode(plaintext)
  );
  const all = new Uint8Array(encryptedBuf);
  const ciphertext = all.slice(0, all.length - 16);
  const tag = all.slice(all.length - 16);
  return {
    iv: bytesToBase64(iv),
    ciphertext: bytesToBase64(ciphertext),
    tag: bytesToBase64(tag)
  };
}

async function signRequestHmac(
  macKey: CryptoKey,
  method: string,
  path: string,
  timestamp: string,
  nonce: string,
  rawBody: string
): Promise<string> {
  const bodyHash = await sha256Hex(rawBody);
  const canonical = `${method.toUpperCase()}\n${path}\n${timestamp}\n${nonce}\n${bodyHash}`;
  const sigBuf = await crypto.subtle.sign("HMAC", macKey, new TextEncoder().encode(canonical));
  return bytesToHex(new Uint8Array(sigBuf));
}

export async function checkAdminSession(): Promise<{ isAdmin: boolean; expiresAt?: number }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch("/api/admin/session", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: {
          "X-HS-Requested-With": CUSTOM_SECURITY_HEADER
        }
      });
      if (res.status === 503 && attempt === 0) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      if (!res.ok) {
        activeChannelSecretBytes = null;
        return { isAdmin: false };
      }
      const data = (await res.json()) as {
        isAdmin?: boolean;
        channelSecretB64?: string;
        expiresAt?: number;
      };
      if (data.isAdmin && data.channelSecretB64) {
        activeChannelSecretBytes = base64ToBytes(data.channelSecretB64);
        return { isAdmin: true, expiresAt: data.expiresAt };
      }
      activeChannelSecretBytes = null;
      return { isAdmin: false };
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 400));
        continue;
      }
      activeChannelSecretBytes = null;
      return { isAdmin: false };
    }
  }
  activeChannelSecretBytes = null;
  return { isAdmin: false };
}

export async function loginWithAdminCode(code: string): Promise<{ isAdmin: boolean; error?: string }> {
  const trimmed = code.trim();
  if (!/^[A-Za-z0-9]{16}$/.test(trimmed)) {
    return { isAdmin: false, error: "Admin code must be exactly 16 alphanumeric characters." };
  }

  // 1. Fetch ephemeral single-use ECDH P-256 challenge from server
  const chRes = await fetch("/api/admin/challenge", {
    method: "GET",
    credentials: "same-origin",
    cache: "no-store",
    headers: {
      "X-HS-Requested-With": CUSTOM_SECURITY_HEADER
    }
  });
  if (!chRes.ok) {
    const err = await chRes.json().catch(() => ({}));
    return { isAdmin: false, error: err.error || "Failed to initiate secure handshake." };
  }
  const ch = (await chRes.json()) as {
    challengeToken: string;
    serverPublicKeyJwk: JsonWebKey;
    challengeNonce: string;
  };

  // 2. Generate ephemeral client ECDH P-256 keypair and derive shared secret
  const clientPair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const exportedJwk = await crypto.subtle.exportKey("jwk", clientPair.publicKey);
  const clientPublicKeyJwk: JsonWebKey = {
    kty: "EC",
    crv: "P-256",
    x: exportedJwk.x,
    y: exportedJwk.y
  };
  const serverPubKey = await crypto.subtle.importKey(
    "jwk",
    ch.serverPublicKeyJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    []
  );
  const sharedBits = await crypto.subtle.deriveBits(
    { name: "ECDH", public: serverPubKey },
    clientPair.privateKey,
    256
  );
  const sharedBytes = new Uint8Array(sharedBits);

  // 3. Derive separate AES-256-GCM + HMAC-SHA256 keys via HKDF-SHA256
  const timestamp = String(Date.now());
  const nonce = randomNonce();
  const path = "/api/admin/login";
  const { encKey, macKey } = await deriveChannelKeys(sharedBytes, `${ch.challengeNonce}:${nonce}`, "hs:login:v2");

  // 4. Encrypt sensitive code with AES-256-GCM (AAD-bound) and sign request with HMAC-SHA256
  const aad = `POST:${path}:${timestamp}:${nonce}`;
  const encrypted = await encryptAes256Gcm(JSON.stringify({ code: trimmed }), encKey, aad);
  const rawBody = JSON.stringify({
    challengeToken: ch.challengeToken,
    clientPublicKeyJwk,
    encrypted
  });
  const signature = await signRequestHmac(macKey, "POST", path, timestamp, nonce, rawBody);
  sharedBytes.fill(0);

  const loginRes = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-HS-Requested-With": CUSTOM_SECURITY_HEADER,
      "X-HS-Timestamp": timestamp,
      "X-HS-Nonce": nonce,
      "X-HS-Signature": signature
    },
    body: rawBody
  });

  const result = (await loginRes.json().catch(() => ({}))) as {
    isAdmin?: boolean;
    channelSecretB64?: string;
    error?: string;
  };
  if (!loginRes.ok || !result.isAdmin || !result.channelSecretB64) {
    activeChannelSecretBytes = null;
    return { isAdmin: false, error: result.error || "Invalid or expired cryptographic admin code." };
  }

  activeChannelSecretBytes = base64ToBytes(result.channelSecretB64);
  return { isAdmin: true };
}

export async function logoutAdminSession(): Promise<void> {
  if (activeChannelSecretBytes) {
    activeChannelSecretBytes.fill(0);
    activeChannelSecretBytes = null;
  }
  await fetch("/api/admin/logout", {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "X-HS-Requested-With": CUSTOM_SECURITY_HEADER
    }
  }).catch(() => {});
}

export type AdminMutationAction =
  | "saveWeapon"
  | "saveWeaponsBatch"
  | "deleteWeapon"
  | "saveTemplatePage"
  | "deleteTemplatePage"
  | "saveCalibration";

export async function sendEncryptedAdminMutation(
  action: AdminMutationAction,
  payload: unknown
): Promise<void> {
  if (!activeChannelSecretBytes) {
    const sess = await checkAdminSession();
    if (!sess.isAdmin || !activeChannelSecretBytes) {
      throw new Error("Admin session expired. Sign in again with a new 16-char code.");
    }
  }

  const timestamp = String(Date.now());
  const nonce = randomNonce();
  const path = "/api/admin/mutate";

  // Per-request ephemeral AES-256-GCM + HMAC-SHA256 keys derived via HKDF-SHA256
  const { encKey, macKey } = await deriveChannelKeys(activeChannelSecretBytes, nonce, "hs:mutate:v2");
  const aad = `POST:${path}:${timestamp}:${nonce}`;
  const encrypted = await encryptAes256Gcm(JSON.stringify({ action, payload }), encKey, aad);
  const rawBody = JSON.stringify({ encrypted });
  const signature = await signRequestHmac(macKey, "POST", path, timestamp, nonce, rawBody);

  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      "X-HS-Requested-With": CUSTOM_SECURITY_HEADER,
      "X-HS-Timestamp": timestamp,
      "X-HS-Nonce": nonce,
      "X-HS-Signature": signature
    },
    body: rawBody
  });

  if (!res.ok) {
    if (res.status === 401 && activeChannelSecretBytes) {
      activeChannelSecretBytes.fill(0);
      activeChannelSecretBytes = null;
    }
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error || `Secure request rejected (${res.status}).`);
  }
}
