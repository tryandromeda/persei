// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { signValue, unsignValue } from "./cookies.ts";
import { badRequest, forbidden, unauthorized } from "./errors.ts";
import { Router } from "./router.ts";
import type { Context } from "./context.ts";
import type { Session } from "./session.ts";
import type { Middleware, State } from "./types.ts";

const DEFAULT_ITERATIONS = 210_000;
const HASH_ALGO = "SHA-512";
const SALT_BYTES = 16;
const KEY_BITS = 256;
const SCHEME = "pbkdf2-sha512";
const OAUTH_TIMEOUT_MS = 10_000;

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toBase64Url(bytes: Uint8Array): string {
  return toBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function randomBase64Url(byteLength: number): string {
  return toBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
}

/** Constant-time string comparison. */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function derivePbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations, hash: HASH_ALGO },
    key,
    KEY_BITS,
  );
  return toBase64(new Uint8Array(bits));
}

export interface HashPasswordOptions {
  iterations?: number;
}

/** Hash a password using PBKDF2-SHA512 with a random salt. */
export async function hashPassword(password: string, options: HashPasswordOptions = {}): Promise<string> {
  const iterations = options.iterations ?? DEFAULT_ITERATIONS;
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError("PBKDF2 iterations must be a positive integer");
  }
  const salt = crypto.getRandomValues(new Uint8Array(SALT_BYTES));
  const digest = await derivePbkdf2(password, salt, iterations);
  return `${SCHEME}$${iterations}$${toBase64(salt)}$${digest}`;
}

/** Verify a password against an encoded PBKDF2-SHA512 hash. */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== SCHEME) return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1) return false;
  let salt: Uint8Array;
  try {
    salt = fromBase64(parts[2]);
  } catch {
    return false;
  }
  const computed = await derivePbkdf2(password, salt, iterations);
  return timingSafeEqual(computed, parts[3]);
}

/** Return true if a stored hash uses an older scheme or fewer iterations than the target. */
export function needsRehash(storedHash: string, options: HashPasswordOptions = {}): boolean {
  const targetIterations = options.iterations ?? DEFAULT_ITERATIONS;
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== SCHEME) return true;
  const iterations = Number(parts[1]);
  return !Number.isInteger(iterations) || iterations < targetIterations;
}

function getSession<S extends object>(ctx: Context<S>): Session {
  const sess = (ctx.state as Record<string, unknown>).session as Session | undefined;
  if (!sess) {
    throw new Error("Auth requires session() middleware to be registered first");
  }
  return sess;
}

export interface AuthOptions<U = unknown, S extends object = State> {
  /** Load the current user for a session user ID. Return null or undefined if not found. */
  loadUser: (userId: string, ctx: Context<S>) => Promise<U | null | undefined> | U | null | undefined;
  /** Session key storing the authenticated user ID. Defaults to "userId". */
  sessionKey?: string;
  /** Property name set on ctx.state. Defaults to "user". */
  stateKey?: string;
}

/** Load the authenticated user from the active session into ctx.state. */
export function auth<U = unknown, S extends object = State>(options: AuthOptions<U, S>): Middleware<S> {
  const sessionKey = options.sessionKey ?? "userId";
  const stateKey = options.stateKey ?? "user";

  return async (ctx, next) => {
    const sess = getSession(ctx);
    const rawId = sess.get(sessionKey);
    const state = ctx.state as Record<string, unknown>;
    if (typeof rawId === "string" && rawId.length > 0) {
      const user = await options.loadUser(rawId, ctx);
      if (user !== null && user !== undefined) {
        state[stateKey] = user;
      } else {
        // Clear stale user IDs when an account no longer exists.
        sess.delete(sessionKey);
        state[stateKey] = null;
      }
    } else {
      state[stateKey] = null;
    }
    return next();
  };
}

export interface SignInOptions {
  sessionKey?: string;
  /** Regenerate the session ID on sign-in to prevent session fixation. Defaults to true. */
  regenerate?: boolean;
}

/** Attach an authenticated user ID to the session, regenerating the session ID by default. */
export async function signIn<S extends object>(
  ctx: Context<S>,
  userId: string,
  options: SignInOptions = {},
): Promise<void> {
  const sess = getSession(ctx);
  const sessionKey = options.sessionKey ?? "userId";
  if (options.regenerate !== false) {
    await sess.regenerate();
  }
  sess.set(sessionKey, userId);
}

export interface SignOutOptions {
  stateKey?: string;
}

/** Destroy the active session and clear the user on ctx.state. */
export async function signOut<S extends object>(
  ctx: Context<S>,
  options: SignOutOptions = {},
): Promise<void> {
  const sess = getSession(ctx);
  const stateKey = options.stateKey ?? "user";
  await sess.destroy();
  (ctx.state as Record<string, unknown>)[stateKey] = null;
}

export interface RequireAuthOptions {
  stateKey?: string;
  /** When set, unauthenticated GET requests redirect here instead of throwing 401. */
  redirectTo?: string;
  /** Query parameter name used to preserve the return path on redirect. Defaults to "next". */
  nextParam?: string;
}

/** Reject unauthenticated requests with 401, or redirect browser GET requests to a login path. */
export function requireAuth<S extends object = State>(options: RequireAuthOptions = {}): Middleware<S> {
  const stateKey = options.stateKey ?? "user";
  const nextParam = options.nextParam ?? "next";

  return (ctx, next) => {
    const user = (ctx.state as Record<string, unknown>)[stateKey];
    if (user !== null && user !== undefined) return next();
    if (options.redirectTo && ctx.method === "GET") {
      const target = `${ctx.url.pathname}${ctx.url.search}`;
      const sep = options.redirectTo.includes("?") ? "&" : "?";
      const location = target && target !== "/"
        ? `${options.redirectTo}${sep}${encodeURIComponent(nextParam)}=${encodeURIComponent(target)}`
        : options.redirectTo;
      return ctx.redirect(location, 302);
    }
    throw unauthorized("Authentication required");
  };
}

export interface RequireRoleOptions {
  stateKey?: string;
}

/** Ensure the current user is authenticated and satisfies a role or predicate check. */
export function requireRole<U = unknown, S extends object = State>(
  check: string | readonly string[] | ((user: U, ctx: Context<S>) => boolean | Promise<boolean>),
  options: RequireRoleOptions = {},
): Middleware<S> {
  const stateKey = options.stateKey ?? "user";
  const allowedRoles = typeof check === "string" ? new Set([check]) : Array.isArray(check) ? new Set(check) : null;

  return async (ctx, next) => {
    const user = (ctx.state as Record<string, unknown>)[stateKey] as U | null | undefined;
    if (user === null || user === undefined) {
      throw unauthorized("Authentication required");
    }
    let allowed: boolean;
    if (typeof check === "function") {
      allowed = await check(user, ctx);
    } else {
      const role = (user as Record<string, unknown>).role;
      const roles = (user as Record<string, unknown>).roles;
      allowed =
        (typeof role === "string" && allowedRoles!.has(role)) ||
        (Array.isArray(roles) && roles.some((r) => typeof r === "string" && allowedRoles!.has(r)));
    }
    if (!allowed) throw forbidden("Insufficient permissions");
    return next();
  };
}

export interface PkcePair {
  verifier: string;
  challenge: string;
  method: "S256";
}

/** Generate a PKCE S256 verifier and challenge pair. */
export async function createPkcePair(): Promise<PkcePair> {
  const verifier = randomBase64Url(32);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = toBase64Url(new Uint8Array(digest));
  return { verifier, challenge, method: "S256" };
}

export interface OAuth2Tokens {
  accessToken: string;
  tokenType: string;
  scope?: string;
  refreshToken?: string;
  expiresIn?: number;
  idToken?: string;
  raw: Record<string, unknown>;
}

export interface OAuth2Profile {
  provider: string;
  id: string;
  email?: string;
  name?: string;
  username?: string;
  avatarUrl?: string;
  raw: Record<string, unknown>;
}

export interface OAuth2Provider {
  name: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  authorizeUrl: string;
  tokenUrl: string;
  scopes: readonly string[];
  pkce?: boolean;
  extraAuthorizeParams?: Record<string, string>;
  fetchProfile: (tokens: OAuth2Tokens) => Promise<OAuth2Profile>;
}

export interface ProviderCredentials {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes?: readonly string[];
}

async function fetchJson(url: string, init: RequestInit): Promise<Record<string, unknown>> {
  const isGet = !init.method || init.method.toUpperCase() === "GET";
  const maxAttempts = isGet ? 2 : 1;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`OAuth2 request to ${url} failed with status ${res.status}`);
      }
      return await res.json() as Record<string, unknown>;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && err instanceof TypeError) continue;
      throw err;
    }
  }
  throw lastErr;
}

/** GitHub OAuth2 provider configuration. */
export function githubProvider(creds: ProviderCredentials): OAuth2Provider {
  return {
    name: "github",
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
    redirectUri: creds.redirectUri,
    authorizeUrl: "https://github.com/login/oauth/authorize",
    tokenUrl: "https://github.com/login/oauth/access_token",
    scopes: creds.scopes ?? ["read:user", "user:email"],
    pkce: true,
    fetchProfile: async (tokens) => {
      const headers = {
        Authorization: `Bearer ${tokens.accessToken}`,
        Accept: "application/vnd.github+json",
        "User-Agent": "persei-auth",
      };
      const user = await fetchJson("https://api.github.com/user", { headers });
      let email = typeof user.email === "string" ? user.email : undefined;
      if (!email) {
        try {
          const res = await fetch("https://api.github.com/user/emails", {
            headers,
            signal: AbortSignal.timeout(OAUTH_TIMEOUT_MS),
          });
          if (res.ok) {
            const emails = await res.json() as Array<{ email: string; primary: boolean; verified: boolean }>;
            const primary = emails.find((e) => e.primary && e.verified) ?? emails.find((e) => e.verified);
            email = primary?.email;
          }
        } catch {
          // Email lookup is optional when user:email scope is omitted.
        }
      }
      return {
        provider: "github",
        id: String(user.id),
        email,
        name: typeof user.name === "string" ? user.name : undefined,
        username: typeof user.login === "string" ? user.login : undefined,
        avatarUrl: typeof user.avatar_url === "string" ? user.avatar_url : undefined,
        raw: user,
      };
    },
  };
}

/** Google OAuth2 provider configuration. */
export function googleProvider(creds: ProviderCredentials): OAuth2Provider {
  return {
    name: "google",
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
    redirectUri: creds.redirectUri,
    authorizeUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    scopes: creds.scopes ?? ["openid", "email", "profile"],
    pkce: true,
    fetchProfile: async (tokens) => {
      const user = await fetchJson("https://openidconnect.googleapis.com/v1/userinfo", {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      return {
        provider: "google",
        id: String(user.sub),
        email: typeof user.email === "string" ? user.email : undefined,
        name: typeof user.name === "string" ? user.name : undefined,
        avatarUrl: typeof user.picture === "string" ? user.picture : undefined,
        raw: user,
      };
    },
  };
}

/** Discord OAuth2 provider configuration. */
export function discordProvider(creds: ProviderCredentials): OAuth2Provider {
  return {
    name: "discord",
    clientId: creds.clientId,
    clientSecret: creds.clientSecret,
    redirectUri: creds.redirectUri,
    authorizeUrl: "https://discord.com/oauth2/authorize",
    tokenUrl: "https://discord.com/api/oauth2/token",
    scopes: creds.scopes ?? ["identify", "email"],
    pkce: true,
    fetchProfile: async (tokens) => {
      const user = await fetchJson("https://discord.com/api/users/@me", {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      const id = String(user.id);
      const avatar = typeof user.avatar === "string"
        ? `https://cdn.discordapp.com/avatars/${id}/${user.avatar}.png`
        : undefined;
      return {
        provider: "discord",
        id,
        email: typeof user.email === "string" ? user.email : undefined,
        name: typeof user.global_name === "string" ? user.global_name : undefined,
        username: typeof user.username === "string" ? user.username : undefined,
        avatarUrl: avatar,
        raw: user,
      };
    },
  };
}

/** Build an OAuth2 authorization URL with state and optional PKCE parameters. */
export function buildAuthorizeUrl(
  provider: OAuth2Provider,
  state: string,
  pkce?: PkcePair,
): string {
  const url = new URL(provider.authorizeUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", provider.clientId);
  url.searchParams.set("redirect_uri", provider.redirectUri);
  if (provider.scopes.length > 0) {
    url.searchParams.set("scope", provider.scopes.join(" "));
  }
  url.searchParams.set("state", state);
  if (pkce) {
    url.searchParams.set("code_challenge", pkce.challenge);
    url.searchParams.set("code_challenge_method", pkce.method);
  }
  if (provider.extraAuthorizeParams) {
    for (const [key, value] of Object.entries(provider.extraAuthorizeParams)) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
}

export interface OAuth2RoutesOptions<S extends object = State> {
  provider: OAuth2Provider;
  /** Secret used to sign the temporary OAuth state cookie. */
  cookieSecret: string;
  /** Called after verifying state, exchanging the code, and fetching the user profile. */
  onSuccess: (result: {
    profile: OAuth2Profile;
    tokens: OAuth2Tokens;
    ctx: Context<S>;
  }) => Promise<Response | void> | Response | void;
  /** Optional custom handler when the provider returns an error or callback fails. */
  onError?: (err: unknown, ctx: Context<S>) => Promise<Response | void> | Response | void;
  /** Mark the OAuth state cookie Secure. Defaults to false for local HTTP development. */
  secureCookie?: boolean;
  /** Override token exchange for testing or custom providers. */
  exchangeCode?: (code: string, verifier?: string) => Promise<OAuth2Tokens>;
}

async function defaultExchangeCode(
  provider: OAuth2Provider,
  code: string,
  verifier?: string,
): Promise<OAuth2Tokens> {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: provider.clientId,
    client_secret: provider.clientSecret,
    redirect_uri: provider.redirectUri,
    code,
  });
  if (verifier) body.set("code_verifier", verifier);

  const raw = await fetchJson(provider.tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: body.toString(),
  });
  if (typeof raw.error === "string") {
    throw new Error(`OAuth2 token error (${raw.error})`);
  }
  if (typeof raw.access_token !== "string" || !raw.access_token) {
    throw new Error("OAuth2 token response missing access_token");
  }
  return {
    accessToken: raw.access_token,
    tokenType: typeof raw.token_type === "string" ? raw.token_type : "Bearer",
    scope: typeof raw.scope === "string" ? raw.scope : undefined,
    refreshToken: typeof raw.refresh_token === "string" ? raw.refresh_token : undefined,
    expiresIn: typeof raw.expires_in === "number" ? raw.expires_in : undefined,
    idToken: typeof raw.id_token === "string" ? raw.id_token : undefined,
    raw,
  };
}

/**
 * Create a mountable Router providing GET /login and GET /callback for an OAuth2 provider.
 * Mount with app.use("/auth/github", oauth2Routes({ ... })).
 */
export function oauth2Routes<S extends object = State>(options: OAuth2RoutesOptions<S>): Router<S> {
  if (!options.cookieSecret) {
    throw new TypeError("OAuth2 cookieSecret must not be empty");
  }
  const { provider } = options;
  const stateCookieName = `persei_oauth_${provider.name}`;
  const cookieOpts = {
    httpOnly: true,
    sameSite: "Lax" as const,
    path: "/",
    secure: options.secureCookie ?? false,
    maxAge: 600,
  };

  const router = new Router<S>();

  router.get("/login", async (ctx) => {
    const state = randomBase64Url(24);
    const pkce = provider.pkce !== false ? await createPkcePair() : undefined;
    const payload = JSON.stringify({ state, verifier: pkce?.verifier ?? null });
    ctx.cookies.set(stateCookieName, await signValue(payload, options.cookieSecret), cookieOpts);
    return ctx.redirect(buildAuthorizeUrl(provider, state, pkce), 302);
  });

  router.get("/callback", async (ctx) => {
    const fail = async (err: unknown) => {
      ctx.cookies.delete(stateCookieName, { path: "/", secure: cookieOpts.secure });
      if (options.onError) return options.onError(err, ctx);
      throw err;
    };

    const providerError = ctx.query.get("error");
    if (providerError) {
      return fail(badRequest(`OAuth2 provider error: ${providerError}`));
    }

    const code = ctx.query.get("code");
    const returnedState = ctx.query.get("state");
    if (!code || !returnedState) {
      return fail(badRequest("Missing OAuth2 code or state parameter"));
    }

    const signedCookie = ctx.cookies.get(stateCookieName);
    ctx.cookies.delete(stateCookieName, { path: "/", secure: cookieOpts.secure });
    if (!signedCookie) {
      return fail(badRequest("Missing OAuth2 state cookie"));
    }

    const rawPayload = await unsignValue(signedCookie, options.cookieSecret);
    if (!rawPayload) {
      return fail(badRequest("Invalid OAuth2 state signature"));
    }

    let stored: { state?: unknown; verifier?: unknown };
    try {
      stored = JSON.parse(rawPayload) as { state?: unknown; verifier?: unknown };
    } catch {
      return fail(badRequest("Malformed OAuth2 state payload"));
    }

    if (typeof stored.state !== "string" || !timingSafeEqual(stored.state, returnedState)) {
      return fail(badRequest("OAuth2 state mismatch"));
    }

    try {
      const verifier = typeof stored.verifier === "string" ? stored.verifier : undefined;
      const tokens = options.exchangeCode
        ? await options.exchangeCode(code, verifier)
        : await defaultExchangeCode(provider, code, verifier);
      const profile = await provider.fetchProfile(tokens);
      return await options.onSuccess({ profile, tokens, ctx });
    } catch (err) {
      return fail(err);
    }
  });

  return router;
}
