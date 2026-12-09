// Andromeda Cantina server entry point.

import { env } from "andromeda:process";
import {
  App,
  bodyLimit,
  buildIslands,
  csrf,
  defineIslands,
  githubProvider,
  hydrationRuntime,
  loadAssetManifest,
  logger,
  oauth2Routes,
  rateLimit,
  serveStatic,
  session,
  signIn,
} from "persei";
import type { CantinaState, Context } from "./context.ts";
import {
  findOrCreateGithubUser,
  findUserById,
  findUserIdByTokenHash,
  getSnippetByOwnerAndSlug,
  getUserEnvMap,
  openDb,
  recordRun,
  SqliteRateLimitStore,
  SqliteSessionStore,
} from "./db.ts";
import { hashAccessToken } from "./crypto.ts";
import { publishRun } from "./events.ts";
import { normalizeUsername, parseSnippetConfig } from "./helpers.ts";
import { bytesToBase64, runHttpSnippet } from "./runner.ts";
import { registerAuthRoutes } from "./routes/auth.tsx";
import { registerPageRoutes } from "./routes/pages.tsx";
import { registerApiRoutes } from "./routes/api.ts";

await Promise.resolve();

const ROOT_DIR = decodeURIComponent(new URL(".", import.meta.url).pathname);

const PRODUCTION = env.get("APP_ENV") === "production";
const SESSION_SECRET = env.get("SESSION_SECRET") ?? (PRODUCTION ? "" : "cantina-dev-secret-change-me");
if (!SESSION_SECRET) throw new Error("SESSION_SECRET is required in production");
const ENCRYPTION_KEY = env.get("CANTINA_ENCRYPTION_KEY") ?? SESSION_SECRET;

const PORT = Number(env.get("PORT") ?? "8095");
const BIND_HOST = env.get("BIND_HOST") ?? "0.0.0.0";
const EXPLICIT_ORIGIN = env.get("PUBLIC_ORIGIN") ?? env.get("RENDER_EXTERNAL_URL");
const PUBLIC_ORIGIN = (EXPLICIT_ORIGIN ?? `http://localhost:${PORT}`).replace(/\/+$/, "");
const ASSET_MANIFEST = env.get("ASSET_MANIFEST");
const DB_PATH = env.get("DB_PATH") ?? `${ROOT_DIR}cantina.sqlite`;

const GITHUB_CLIENT_ID = env.get("GITHUB_CLIENT_ID") ?? "";
const GITHUB_CLIENT_SECRET = env.get("GITHUB_CLIENT_SECRET") ?? "";
const GITHUB_AUTH_ENABLED = Boolean(GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET);

const isServeWorker = typeof globalThis.name === "string" &&
  globalThis.name.startsWith("serve-worker-");

const manifest = ASSET_MANIFEST
  ? loadAssetManifest(ASSET_MANIFEST)
  : await buildIslands(`${ROOT_DIR}islands`, { outDir: `${ROOT_DIR}public/assets` });

const db = openDb(DB_PATH);
const islands = await defineIslands(`${ROOT_DIR}islands`, { manifest });

const app = new App<CantinaState>();

app.use(logger());
app.use(bodyLimit(2 * 1024 * 1024));

// Skip CSRF checks for hosted /x/ endpoints and /raw/ fetches.
const csrfMiddleware = csrf({
  allowedOrigins: EXPLICIT_ORIGIN
    ? [PUBLIC_ORIGIN]
    : [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`],
});
app.use((ctx, next) => {
  if (ctx.path.startsWith("/x/") || ctx.path.startsWith("/raw/")) return next();
  return csrfMiddleware(ctx, next);
});

app.use(
  rateLimit({
    store: new SqliteRateLimitStore(db),
    rules: [
      {
        name: "auth",
        limit: 15,
        windowMs: 15 * 60_000,
        match: (ctx) => ctx.method === "POST" && (ctx.path === "/login" || ctx.path === "/signup"),
      },
      {
        name: "exec",
        limit: 60,
        windowMs: 60_000,
        match: (ctx) => ctx.path.startsWith("/x/") || ctx.path.endsWith("/run"),
      },
      {
        name: "write",
        limit: 120,
        windowMs: 60_000,
        match: (ctx) => ctx.method !== "GET" && ctx.method !== "HEAD",
      },
    ],
  }),
);

app.use(
  session({
    secret: SESSION_SECRET,
    store: new SqliteSessionStore(db),
    cookie: { secure: PRODUCTION },
  }),
);

app.use(hydrationRuntime({ manifest }));
app.use(serveStatic({ root: `${ROOT_DIR}public/assets`, prefix: "/assets", maxAgeSeconds: 31536000 }));
app.use(serveStatic({ root: `${ROOT_DIR}public`, prefix: "/public" }));

app.use((ctx, next) => {
  ctx.state.db = db;
  ctx.state.islands = islands;
  ctx.state.githubAuthEnabled = GITHUB_AUTH_ENABLED;
  ctx.state.publicOrigin = PUBLIC_ORIGIN;
  ctx.state.encryptionKey = ENCRYPTION_KEY;
  const rawUserId = ctx.state.session.get("userId");
  const userId = typeof rawUserId === "number"
    ? rawUserId
    : typeof rawUserId === "string"
    ? Number(rawUserId)
    : NaN;
  ctx.state.user = Number.isInteger(userId) && userId > 0 ? (findUserById(db, userId) ?? null) : null;
  return next();
});

if (GITHUB_AUTH_ENABLED) {
  const redirectUri = env.get("GITHUB_REDIRECT_URI") ?? `${PUBLIC_ORIGIN}/auth/github/callback`;
  app.use(
    "/auth/github",
    oauth2Routes({
      provider: githubProvider({
        clientId: GITHUB_CLIENT_ID,
        clientSecret: GITHUB_CLIENT_SECRET,
        redirectUri,
      }),
      cookieSecret: SESSION_SECRET,
      secureCookie: PRODUCTION,
      onSuccess: async ({ profile, ctx }) => {
        const user = findOrCreateGithubUser(db, profile);
        await signIn(ctx, String(user.id));
        return ctx.redirect("/");
      },
      onError: (err, ctx) => {
        console.error("GitHub OAuth error", err);
        return ctx.redirect("/login?error=" + encodeURIComponent("GitHub sign-in failed. Please try again."));
      },
    }),
  );
}

// Live hosted HTTP endpoint dispatcher for /x/@username/slug and subpaths.
const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "content-length",
]);

async function resolveBearerUserId(ctx: Context): Promise<number | null> {
  const authHeader = ctx.req.headers.get("authorization") ?? "";
  let token = "";
  if (authHeader.toLowerCase().startsWith("bearer ")) {
    token = authHeader.slice(7).trim();
  } else {
    token = (ctx.query.get("token") ?? "").trim();
  }
  if (!token.startsWith("ctn_")) return null;
  const hash = await hashAccessToken(token);
  return findUserIdByTokenHash(ctx.state.db, hash);
}

async function handleHostedEndpoint(ctx: Context): Promise<Response> {
  const username = normalizeUsername(ctx.params.username ?? "");
  const slug = (ctx.params.slug ?? "").trim();
  const sessionUserId = ctx.state.user?.id ?? 0;
  const snippet = getSnippetByOwnerAndSlug(ctx.state.db, username, slug, sessionUserId);

  if (!snippet || snippet.kind !== "http") {
    return ctx.json({ error: "HTTP endpoint not found." }, { status: 404 });
  }
  if (snippet.visibility === "private" && snippet.owner_id !== sessionUserId) {
    const bearerUserId = await resolveBearerUserId(ctx);
    if (bearerUserId !== snippet.owner_id) {
      return ctx.json(
        { error: "This HTTP endpoint is private. Provide a valid Bearer token." },
        { status: 403 },
      );
    }
  }

  const headersObj: Record<string, string> = {};
  ctx.req.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    // Never forward Cantina session cookies or bearer tokens into user snippets.
    if (lower === "cookie" || lower === "authorization" || HOP_BY_HOP.has(lower)) return;
    headersObj[lower] = value;
  });

  const bodyBytes =
    ctx.method !== "GET" && ctx.method !== "HEAD"
      ? new Uint8Array(await ctx.req.arrayBuffer())
      : new Uint8Array(0);

  const userEnv = await getUserEnvMap(ctx.state.db, snippet.owner_id, ctx.state.encryptionKey);
  const snippetConfig = parseSnippetConfig(snippet.config_json);
  const result = await runHttpSnippet(
    snippet.code,
    {
      method: ctx.method,
      url: ctx.req.url,
      headers: headersObj,
      bodyBase64: bytesToBase64(bodyBytes),
    },
    userEnv,
    snippetConfig,
  );

  const run = recordRun(ctx.state.db, {
    snippetId: snippet.id,
    trigger: "http",
    status: result.status,
    exitCode: result.exitCode,
    httpMethod: ctx.method,
    httpPath: ctx.url.pathname + ctx.url.search,
    httpStatus: result.httpStatus,
    durationMs: result.durationMs,
    stdout: result.stdout,
    stderr: result.stderr,
  });
  publishRun(snippet.id, run);

  const outHeaders = new Headers();
  for (const [k, v] of result.responseHeaders) {
    if (HOP_BY_HOP.has(k.toLowerCase())) continue;
    outHeaders.append(k, v);
  }
  outHeaders.set("x-cantina-duration-ms", String(result.durationMs));
  outHeaders.set("x-cantina-snippet", `@${snippet.owner_username}/${snippet.slug}`);

  return new Response(result.responseBody, {
    status: result.httpStatus,
    headers: outHeaders,
  });
}

app.all("/x/:username/:slug", handleHostedEndpoint);
app.all("/x/:username/:slug/*", handleHostedEndpoint);

// Raw TypeScript/TSX source endpoint for direct `andromeda run <url>` and cross-snippet imports.
app.get("/raw/:username/:slug", async (ctx) => {
  const username = normalizeUsername(ctx.params.username ?? "");
  const rawSlug = (ctx.params.slug ?? "").trim().replace(/\.(tsx?|jsx?)$/i, "");
  const sessionUserId = ctx.state.user?.id ?? 0;
  const snippet = getSnippetByOwnerAndSlug(ctx.state.db, username, rawSlug, sessionUserId);
  if (!snippet) {
    return ctx.text("Snippet not found.", { status: 404 });
  }
  if (snippet.visibility === "private" && snippet.owner_id !== sessionUserId) {
    const bearerUserId = await resolveBearerUserId(ctx);
    if (bearerUserId !== snippet.owner_id) {
      return ctx.text("Private snippet. Provide a valid Bearer token.", { status: 403 });
    }
  }
  return new Response(snippet.code, {
    status: 200,
    headers: {
      "content-type": "text/typescript; charset=utf-8",
      "access-control-allow-origin": "*",
    },
  });
});

registerAuthRoutes(app);
registerApiRoutes(app);
registerPageRoutes(app);

app.listen({
  port: PORT,
  hostname: BIND_HOST,
  entry: import.meta.url,
  onListen: ({ hostname, port }) => {
    if (!isServeWorker) {
      console.log(`Andromeda Cantina running at http://${hostname}:${port}/`);
    }
  },
});
