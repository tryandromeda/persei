// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { App } from "../app.ts";
import { session } from "../session.ts";
import {
  auth,
  createPkcePair,
  githubProvider,
  hashPassword,
  needsRehash,
  oauth2Routes,
  requireAuth,
  requireRole,
  signIn,
  signOut,
  timingSafeEqual,
  verifyPassword,
} from "../auth.ts";
import type { OAuth2Provider } from "../auth.ts";

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function assertEq<T>(actual: T, expected: T, msg: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${b}`);
}

function requestWithCookie(url: string, cookie: string, init: RequestInit = {}): Request {
  const req = new Request(url, init);
  const headers = new Headers(req.headers);
  headers.set("cookie", cookie);
  Object.defineProperty(req, "headers", { value: headers });
  return req;
}

function extractCookies(res: Response): string {
  const values: string[] = [];
  res.headers.forEach((value, key) => {
    if (key.toLowerCase() === "set-cookie") {
      values.push(value.split(";")[0]);
    }
  });
  return values.join("; ");
}

// 1. Password hashing, verification, and needsRehash
{
  const hash = await hashPassword("correct horse battery staple", { iterations: 1000 });
  assert(hash.startsWith("pbkdf2-sha512$1000$"), "hash format");
  assert(await verifyPassword("correct horse battery staple", hash), "valid password verifies");
  assert(!(await verifyPassword("wrong password", hash)), "wrong password rejected");
  assert(!(await verifyPassword("anything", "invalid-format")), "malformed hash rejected");
  assert(needsRehash(hash, { iterations: 2000 }), "needsRehash when iterations increased");
  assert(!needsRehash(hash, { iterations: 1000 }), "does not need rehash at current iterations");
  assert(timingSafeEqual("abc", "abc"), "timingSafeEqual true");
  assert(!timingSafeEqual("abc", "abd"), "timingSafeEqual false");
  assert(!timingSafeEqual("abc", "ab"), "timingSafeEqual length mismatch");
}

// 2. Session-backed auth(), signIn(), signOut(), requireAuth(), requireRole()
{
  interface User {
    id: string;
    name: string;
    role: string;
  }
  const users = new Map<string, User>([
    ["u1", { id: "u1", name: "Alice", role: "member" }],
    ["u2", { id: "u2", name: "Bob", role: "admin" }],
  ]);

  const app = new App<{ user: User | null }>();
  app.use(session({ secret: "test-session-secret" }));
  app.use(auth<User>({ loadUser: (id) => users.get(id) ?? null }));

  app.post("/login/:id", async (ctx) => {
    await signIn(ctx, ctx.params.id);
    return ctx.json({ ok: true });
  });
  app.post("/logout", async (ctx) => {
    await signOut(ctx);
    return ctx.json({ ok: true });
  });
  app.get("/me", requireAuth(), (ctx) => ctx.json(ctx.state.user));
  app.get("/dashboard", requireAuth({ redirectTo: "/login" }), (ctx) => ctx.text(`hi ${ctx.state.user!.name}`));
  app.get("/admin", requireRole("admin"), (ctx) => ctx.text(`admin ${ctx.state.user!.name}`));

  // Unauthenticated checks
  const unauthApi = await app.fetch(new Request("http://localhost/me"));
  assertEq(unauthApi.status, 401, "requireAuth returns 401 by default");

  const unauthRedirect = await app.fetch(new Request("http://localhost/dashboard?tab=1"));
  assertEq(unauthRedirect.status, 302, "requireAuth redirects GET when redirectTo is set");
  assertEq(
    unauthRedirect.headers.get("location"),
    "/login?next=%2Fdashboard%3Ftab%3D1",
    "redirect preserves next path",
  );

  // Sign in as member (u1)
  const loginRes = await app.fetch(new Request("http://localhost/login/u1", { method: "POST" }));
  assertEq(loginRes.status, 200, "login succeeds");
  const memberCookie = extractCookies(loginRes);
  assert(memberCookie.startsWith("sid="), "session cookie issued");

  const meRes = await app.fetch(requestWithCookie("http://localhost/me", memberCookie));
  assertEq(meRes.status, 200, "authenticated /me succeeds");
  assertEq(await meRes.json(), { id: "u1", name: "Alice", role: "member" }, "loaded user matches");

  const dashRes = await app.fetch(requestWithCookie("http://localhost/dashboard", memberCookie));
  assertEq(dashRes.status, 200, "authenticated /dashboard succeeds");
  assertEq(await dashRes.text(), "hi Alice", "dashboard body");

  const forbiddenRes = await app.fetch(requestWithCookie("http://localhost/admin", memberCookie));
  assertEq(forbiddenRes.status, 403, "member blocked from admin route");

  // Sign out invalidates session
  const logoutRes = await app.fetch(
    requestWithCookie("http://localhost/logout", memberCookie, { method: "POST" }),
  );
  assertEq(logoutRes.status, 200, "logout succeeds");

  const afterLogout = await app.fetch(requestWithCookie("http://localhost/me", memberCookie));
  assertEq(afterLogout.status, 401, "old session cookie rejected after signOut");

  // Sign in as admin (u2)
  const adminLogin = await app.fetch(new Request("http://localhost/login/u2", { method: "POST" }));
  const adminCookie = extractCookies(adminLogin);
  const adminRes = await app.fetch(requestWithCookie("http://localhost/admin", adminCookie));
  assertEq(adminRes.status, 200, "admin allowed on admin route");
  assertEq(await adminRes.text(), "admin Bob", "admin body");
}

// 3. PKCE and OAuth2 login + callback flow
{
  const pkce = await createPkcePair();
  assert(pkce.verifier.length >= 40, "PKCE verifier length");
  assert(pkce.challenge.length >= 40, "PKCE challenge length");
  assertEq(pkce.method, "S256", "PKCE method");

  const mockProvider: OAuth2Provider = {
    ...githubProvider({
      clientId: "cid-123",
      clientSecret: "csec-456",
      redirectUri: "http://localhost/auth/github/callback",
    }),
    fetchProfile: async (tokens) => ({
      provider: "github",
      id: "gh-42",
      username: "octocat",
      email: "octo@example.com",
      raw: { token: tokens.accessToken },
    }),
  };

  let receivedVerifier: string | undefined;
  const app = new App();
  app.use(session({ secret: "oauth-session-secret" }));
  app.use(
    "/auth/github",
    oauth2Routes({
      provider: mockProvider,
      cookieSecret: "oauth-cookie-secret",
      exchangeCode: async (code, verifier) => {
        receivedVerifier = verifier;
        return { accessToken: `tok-${code}`, tokenType: "Bearer", raw: {} };
      },
      onSuccess: async ({ profile, ctx }) => {
        await signIn(ctx, profile.id);
        return ctx.json({ signedInAs: profile.username, id: profile.id });
      },
    }),
  );

  // Step 1: GET /auth/github/login redirects to provider with state + PKCE
  const loginRes = await app.fetch(new Request("http://localhost/auth/github/login"));
  assertEq(loginRes.status, 302, "OAuth login redirects");
  const authUrl = new URL(loginRes.headers.get("location")!);
  assertEq(authUrl.origin + authUrl.pathname, "https://github.com/login/oauth/authorize", "authorize URL");
  assertEq(authUrl.searchParams.get("client_id"), "cid-123", "client_id param");
  assertEq(authUrl.searchParams.get("code_challenge_method"), "S256", "PKCE S256 param");
  const state = authUrl.searchParams.get("state")!;
  assert(state.length > 10, "state generated");

  const oauthCookie = extractCookies(loginRes);
  assert(oauthCookie.includes("persei_oauth_github="), "OAuth state cookie set");

  // Step 2: Callback with wrong state is rejected with 400
  const badStateRes = await app.fetch(
    requestWithCookie("http://localhost/auth/github/callback?code=abc&state=wrong", oauthCookie),
  );
  assertEq(badStateRes.status, 400, "mismatched OAuth state rejected");

  // Step 3: Callback with matching state succeeds and passes PKCE verifier
  const cbRes = await app.fetch(
    requestWithCookie(
      `http://localhost/auth/github/callback?code=goodcode&state=${encodeURIComponent(state)}`,
      oauthCookie,
    ),
  );
  assertEq(cbRes.status, 200, "valid OAuth callback succeeds");
  assertEq(await cbRes.json(), { signedInAs: "octocat", id: "gh-42" }, "OAuth profile returned");
  assert(typeof receivedVerifier === "string" && receivedVerifier.length >= 40, "PKCE verifier forwarded");
}

console.log("All auth tests passed!");
