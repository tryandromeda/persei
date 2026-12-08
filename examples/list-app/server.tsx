// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Lists app wiring. Behavior lives in routes/ and islands/.
// Islands are built automatically before the server starts.

import { env } from "andromeda:process";
import { App, buildIslands, bodyLimit, csrf, fileRoutes, defineIslands, githubProvider, hydrationRuntime, loadAssetManifest, logger, oauth2Routes, pwa, rateLimit, serveStatic, session, signIn } from "persei";
import type { ListState } from "./context.ts";
import {
  countUnreadNotifications,
  deleteUnusedImages,
  findOrCreateGithubUser,
  findUserById,
  openDb,
  SqliteRateLimitStore,
  SqliteSessionStore,
} from "./db.ts";
import { vapidKeys } from "./push.ts";

await Promise.resolve();

// Resolved from this file's location, not the cwd.
const ROOT_DIR = decodeURIComponent(new URL(".", import.meta.url).pathname);

const PRODUCTION = env.get("APP_ENV") === "production";
const SESSION_SECRET = env.get("SESSION_SECRET") ?? (PRODUCTION ? "" : "dev-secret-change-me");
if (!SESSION_SECRET) throw new Error("SESSION_SECRET is required in production");
const ASSET_MANIFEST = env.get("ASSET_MANIFEST");

const PUBLIC_ORIGIN = env.get("PUBLIC_ORIGIN");
if (PRODUCTION && !PUBLIC_ORIGIN) throw new Error("PUBLIC_ORIGIN is required in production");
const GITHUB_CLIENT_ID = env.get("GITHUB_CLIENT_ID") ?? "";
const GITHUB_CLIENT_SECRET = env.get("GITHUB_CLIENT_SECRET") ?? "";
const GITHUB_AUTH_ENABLED = Boolean(GITHUB_CLIENT_ID && GITHUB_CLIENT_SECRET);
const PORT = Number(env.get("PORT") ?? "8090");
// Not HOSTNAME: Docker sets that to the container ID.
const BIND_HOST = env.get("BIND_HOST") ?? "0.0.0.0";
// Overridable so deployments can use a mounted volume.
const DB_PATH = env.get("DB_PATH") ?? `${ROOT_DIR}list-app.sqlite`;

// serve() workers re-run this file with `globalThis.name` set to `serve-worker-N`.
const isServeWorker = typeof globalThis.name === "string" &&
  globalThis.name.startsWith("serve-worker-");
const JOBS = Math.max(1, Number(env.get("ANDROMEDA_JOBS") ?? "1") || 1);

const manifest = ASSET_MANIFEST
  ? loadAssetManifest(ASSET_MANIFEST)
  : await buildIslands(`${ROOT_DIR}islands`, { outDir: `${ROOT_DIR}public/assets` });

const db = openDb(DB_PATH);

// Make the push key before any worker starts, so they all read the same one
if (!isServeWorker) await vapidKeys(db);

// Hourly sweep for unused tier-list images, primary process only.
if (!isServeWorker) {
  const sweepImages = () => {
    try {
      const removed = deleteUnusedImages(db);
      if (removed > 0) {
        console.log(`Removed ${removed} unused image${removed === 1 ? "" : "s"}`);
      }
    } catch (error) {
      console.error("Image cleanup failed:", (error as Error).message);
    }
  };
  sweepImages();
  setInterval(sweepImages, 60 * 60_000);
}
const islands = await defineIslands(`${ROOT_DIR}islands`, { manifest });
if (!isServeWorker) {
  console.log("Discovered islands:", Object.keys(islands).join(", "));
}

const app = new App<ListState>();

app.use(logger());
app.use(bodyLimit(10 * 1024 * 1024));
app.use(csrf({ allowedOrigins: PUBLIC_ORIGIN ? [PUBLIC_ORIGIN] : [`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`] }));

// Rate limit before session and route work. Budgets are per client IP; static assets are unlimited.
app.use(rateLimit({
  store: new SqliteRateLimitStore(db),
  rules: [
    {
      // Tight budget against online password guessing.
      name: "auth",
      limit: 10,
      windowMs: 15 * 60_000,
      match: (ctx) =>
        ctx.method === "POST" &&
        (ctx.path === "/login" || ctx.path === "/signup"),
    },
    {
      // Moving or editing an item. Ranking a tier list sends one per drag.
      name: "arrange",
      limit: 300,
      windowMs: 60_000,
      match: (ctx) =>
        ctx.method === "PUT" && /^\/api\/lists\/\d+\/items\/\d+$/.test(ctx.path),
    },
    {
      // Adding items. Dropping a folder of pictures sends one request each.
      name: "add-items",
      limit: 200,
      windowMs: 60_000,
      match: (ctx) =>
        ctx.method === "POST" && /^\/api\/lists\/\d+\/items$/.test(ctx.path),
    },
    {
      // Every other write.
      name: "write",
      limit: 60,
      windowMs: 60_000,
      match: (ctx) => ctx.method !== "GET" && ctx.method !== "HEAD",
    },
    {
      name: "read",
      limit: 300,
      windowMs: 60_000,
      // Images are exempt like static assets.
      match: (ctx) =>
        !ctx.path.startsWith("/public/") && !ctx.path.startsWith("/assets/") && !ctx.path.startsWith("/images/"),
    },
  ],
}));
// Sessions in SQLite so every serve() worker sees them.
app.use(session({
  secret: SESSION_SECRET,
  store: new SqliteSessionStore(db),
  cookie: { secure: PRODUCTION },
}));
app.use(hydrationRuntime({ manifest }));
app.use(serveStatic({ root: `${ROOT_DIR}public/assets`, prefix: "/assets", maxAgeSeconds: 31536000 }));
app.use(serveStatic({ root: `${ROOT_DIR}public`, prefix: "/public" }));

// Per-request state that routes read via helpers.ts.
app.use((ctx, next) => {
  ctx.state.db = db;
  ctx.state.islands = islands;
  ctx.state.githubAuthEnabled = GITHUB_AUTH_ENABLED;
  const userSession = ctx.state.session;
  const rawUserId = userSession.get("userId");
  const userId = typeof rawUserId === "number" ? rawUserId : typeof rawUserId === "string" ? Number(rawUserId) : NaN;
  const currentUser = Number.isInteger(userId) && userId > 0 ? (findUserById(db, userId) ?? null) : null;
  ctx.state.user = currentUser;
  ctx.state.unreadCount = currentUser ?
    countUnreadNotifications(db, currentUser.id) :
    0;
  return next();
});

if (GITHUB_AUTH_ENABLED) {
  const redirectUri = env.get("GITHUB_REDIRECT_URI") ??
    `${(PUBLIC_ORIGIN ?? `http://localhost:${PORT}`).replace(/\/+$/, "")}/auth/github/callback`;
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
        console.error("GitHub OAuth error:", err);
        return ctx.redirect("/login?error=" + encodeURIComponent("GitHub sign-in failed. Please try again."));
      },
    }),
  );
}

app.use(pwa({
  manifest: {
    name: "Lists",
    short_name: "Lists",
    description: "Discover, fork, and collaboratively curate lists.",
    background_color: "#050506",
    theme_color: "#050506",
    icons: [
      { src: "/public/icons/icon-192.png", sizes: "192x192", purpose: "any" },
      { src: "/public/icons/icon-512.png", sizes: "512x512", purpose: "any" },
      { src: "/public/icons/maskable-512.png", sizes: "512x512", purpose: "maskable" },
    ],
    shortcuts: [
      { name: "Notifications", url: "/notifications", icons: [{ src: "/public/icons/icon-192.png", sizes: "192x192" }] },
      { name: "My lists", url: "/lists", icons: [{ src: "/public/icons/icon-192.png", sizes: "192x192" }] },
    ],
  },
  serviceWorker: `${ROOT_DIR}public/sw.js`,
}));

await fileRoutes(app, { routesDir: `${ROOT_DIR}routes` });

app.listen({
  port: PORT,
  hostname: BIND_HOST,
  // Required for serve() to spawn workers (count from ANDROMEDA_JOBS). Each worker re-runs this
  // file, so cross-request state lives in SQLite. Keep ANDROMEDA_JOBS at or below the vCPU count.
  entry: import.meta.url,
  onListen: ({ hostname, port }) => {
    // Only the primary logs the banner.
    if (!isServeWorker) {
      console.log(
        `Lists running at http://${hostname}:${port}/ (${JOBS} ${
          JOBS === 1 ? "worker" : "workers"
        })`,
      );
    }
  },
});
