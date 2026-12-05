// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export interface CookieOptions {
  /** Seconds until the cookie expires. Wins over `expires` if both are set. */
  maxAge?: number;
  expires?: Date;
  path?: string;
  domain?: string;
  httpOnly?: boolean;
  secure?: boolean;
  sameSite?: "Strict" | "Lax" | "None";
}

/** Parse a `Cookie` request header into a name -> value map. */
export function parseCookies(header: string | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    const name = part.slice(0, eq).trim();
    if (!name) continue;
    const value = part.slice(eq + 1).trim();
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

/** Serialize a single cookie into a `Set-Cookie` header value. */
export function serializeCookie(
  name: string,
  value: string,
  options: CookieOptions = {},
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (options.maxAge !== undefined) {
    parts.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  }
  if (options.expires) parts.push(`Expires=${options.expires.toUTCString()}`);
  parts.push(`Path=${options.path ?? "/"}`);
  if (options.domain) parts.push(`Domain=${options.domain}`);
  if (options.sameSite) parts.push(`SameSite=${options.sameSite}`);
  if (options.secure) parts.push("Secure");
  if (options.httpOnly ?? true) parts.push("HttpOnly");
  return parts.join("; ");
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const pad = padded.length % 4 === 0 ? "" : "=".repeat(4 - (padded.length % 4));
  const binary = atob(padded + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// crypto.subtle sign/verify don't use the imported key yet, so HMAC-SHA256 (RFC 2104) is built on digest
const SHA256_BLOCK_SIZE = 64;

async function sha256(bytes: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array(bytes)));
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function xorPad(key: Uint8Array, pad: number): Uint8Array {
  const out = new Uint8Array(SHA256_BLOCK_SIZE);
  for (let i = 0; i < SHA256_BLOCK_SIZE; i++) out[i] = (key[i] ?? 0) ^ pad;
  return out;
}

async function hmacSha256(key: Uint8Array, message: Uint8Array): Promise<Uint8Array> {
  const keyBytes = key.length > SHA256_BLOCK_SIZE ? await sha256(key) : key;
  const inner = await sha256(concatBytes(xorPad(keyBytes, 0x36), message));
  return sha256(concatBytes(xorPad(keyBytes, 0x5c), inner));
}

/** Sign a value as `value.signature`, tamper-evident via HMAC-SHA256. */
export async function signValue(value: string, secret: string): Promise<string> {
  const sig = await hmacSha256(new TextEncoder().encode(secret), new TextEncoder().encode(value));
  return `${value}.${toBase64Url(sig)}`;
}

/** Verify a string from {@link signValue}. Returns the value, or `null` if the signature is bad. */
export async function unsignValue(signed: string, secret: string): Promise<string | null> {
  const dot = signed.lastIndexOf(".");
  if (dot < 0) return null;
  const value = signed.slice(0, dot);
  const sig = signed.slice(dot + 1);
  let sigBytes: Uint8Array;
  try {
    sigBytes = fromBase64Url(sig);
  } catch {
    return null;
  }
  const expected = await hmacSha256(new TextEncoder().encode(secret), new TextEncoder().encode(value));
  if (expected.length !== sigBytes.length) return null;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected[i] ^ sigBytes[i];
  return diff === 0 ? value : null;
}

/** Queues outgoing `Set-Cookie` headers and reads incoming ones. */
export class CookieJar {
  #values: Record<string, string>;
  #pending: string[] = [];

  constructor(cookieHeader: string | null | undefined) {
    this.#values = parseCookies(cookieHeader);
  }

  get(name: string): string | undefined {
    return this.#values[name];
  }

  has(name: string): boolean {
    return name in this.#values;
  }

  set(name: string, value: string, options?: CookieOptions): void {
    this.#values[name] = value;
    this.#pending.push(serializeCookie(name, value, options));
  }

  delete(name: string, options?: Omit<CookieOptions, "maxAge" | "expires">): void {
    delete this.#values[name];
    this.#pending.push(
      serializeCookie(name, "", { ...options, maxAge: 0, expires: new Date(0) }),
    );
  }

  /** `Set-Cookie` header values queued so far this request. */
  get pending(): readonly string[] {
    return this.#pending;
  }
}
