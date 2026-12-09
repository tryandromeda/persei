// AES-GCM encryption at rest for user environment variables and SHA-256 hashing for API tokens.

const ENC_PREFIX = "enc:v1:";

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`cantina-aes:${secret}`));
  return crypto.subtle.importKey("raw", hash, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function encryptSecret(plaintext: string, masterSecret: string): Promise<string> {
  const key = await deriveAesKey(masterSecret);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoded);
  return `${ENC_PREFIX}${toBase64(iv)}:${toBase64(new Uint8Array(cipherBuf))}`;
}

export async function decryptSecret(stored: string, masterSecret: string): Promise<string> {
  if (!stored.startsWith(ENC_PREFIX)) {
    // Gracefully read legacy plaintext rows created before encryption was enabled.
    return stored;
  }
  const rest = stored.slice(ENC_PREFIX.length);
  const colonIdx = rest.indexOf(":");
  if (colonIdx === -1) return "";
  const iv = fromBase64(rest.slice(0, colonIdx));
  const cipher = fromBase64(rest.slice(colonIdx + 1));
  const key = await deriveAesKey(masterSecret);
  const plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher);
  return new TextDecoder().decode(plainBuf);
}

export function generateAccessToken(): { token: string; prefix: string } {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  const token = `ctn_${toHex(bytes)}`;
  return { token, prefix: token.slice(0, 12) };
}

export async function hashAccessToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return toHex(new Uint8Array(digest));
}
