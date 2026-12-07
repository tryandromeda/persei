// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// PixelApp server wiring on Persei with SQLite, WebSockets, and GPU Canvas thumbnails.

import { upgradeWebSocket } from "andromeda:http";
import { env } from "andromeda:process";
import {
  App,
  bodyLimit,
  buildIslands,
  defineIslands,
  fileRoutes,
  hydrationRuntime,
  loadAssetManifest,
  logger,
  pwa,
  serveStatic,
} from "persei";
import type { CanvasState } from "./context.ts";
import { getRoom, getRoomPixels, getRoomStrokes, openDb } from "./db.ts";
import { RoomHub } from "./hub.ts";
import { renderRoomThumbnailPng } from "./thumbnail.ts";

await Promise.resolve();

const ROOT_DIR = decodeURIComponent(new URL(".", import.meta.url).pathname);
const PORT = Number(env.get("PORT") ?? "8095");
const BIND_HOST = env.get("BIND_HOST") ?? "0.0.0.0";
const DB_PATH = env.get("DB_PATH") ?? `${ROOT_DIR}pixelapp.sqlite`;
const ASSET_MANIFEST = env.get("ASSET_MANIFEST");

const manifest = ASSET_MANIFEST
  ? loadAssetManifest(ASSET_MANIFEST)
  : await buildIslands(`${ROOT_DIR}islands`, { outDir: `${ROOT_DIR}public/assets` });

const db = openDb(DB_PATH);
const hub = new RoomHub();
const islands = await defineIslands(`${ROOT_DIR}islands`, { manifest });

console.log("Discovered islands:", Object.keys(islands).join(", "));

const app = new App<CanvasState>();

app.use(logger());
app.use(bodyLimit(2 * 1024 * 1024));
app.use(hydrationRuntime({ manifest }));
app.use(pwa({
  manifest: {
    name: "PixelApp",
    short_name: "PixelApp",
    description: "Collaborative pixel canvas with the Nyx theme.",
    theme_color: "#040505",
    background_color: "#040505",
  },
  serviceWorker: {
    cacheVersion: "pixelapp-v1",
    precache: ["/public/style.css"],
    offlinePage: true,
    rules: [
      { match: "/assets/", strategy: "cache-first", cacheName: "assets" },
      { match: "/public/", strategy: "stale-while-revalidate", cacheName: "static" },
    ],
  },
}));
app.use(serveStatic({ root: `${ROOT_DIR}public/assets`, prefix: "/assets", maxAgeSeconds: 31536000 }));
app.use(serveStatic({ root: `${ROOT_DIR}public`, prefix: "/public" }));

app.use((ctx, next) => {
  ctx.state.db = db;
  ctx.state.hub = hub;
  ctx.state.islands = islands;
  ctx.state.manifest = manifest;
  return next();
});

// Live server-rendered PNG thumbnail via Andromeda's GPU OffscreenCanvas.
app.get("/boards/:id/thumbnail.png", async (ctx) => {
  const room = getRoom(db, ctx.params.id);
  if (!room) {
    return ctx.text("Board not found", { status: 404 });
  }
  const pixels = getRoomPixels(db, room.id);
  const strokes = getRoomStrokes(db, room.id);
  const png = await renderRoomThumbnailPng(room, pixels, strokes);
  return new Response(png, {
    headers: {
      "content-type": "image/png",
      "cache-control": "no-cache",
    },
  });
});

// Real-time WebSocket collaboration endpoint for a board.
app.get("/ws/boards/:id", (ctx) => {
  const room = getRoom(db, ctx.params.id);
  if (!room) {
    return ctx.text("Board not found", { status: 404 });
  }
  const name = ctx.url.searchParams.get("name") ?? undefined;
  const { socket, response } = upgradeWebSocket(ctx.req);
  hub.attach(db, room.id, socket, name);
  return response;
});

await fileRoutes(app, { routesDir: `${ROOT_DIR}routes` });

app.listen({
  port: PORT,
  hostname: BIND_HOST,
  onListen: ({ hostname, port }) => {
    console.log(`PixelApp running at http://${hostname}:${port}/`);
  },
});
