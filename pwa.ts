// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Web app manifest builder, service worker generator, head helpers, and PWA middleware.

import { readTextFileSync } from "andromeda:fs";
import { Fragment, h } from "https://esm.sh/preact@10.29.8";
import { getMimeType } from "./mime.ts";
import type { Middleware, State } from "./types.ts";

export interface WebManifestIcon {
  src: string;
  sizes?: string;
  type?: string;
  purpose?: "any" | "maskable" | "monochrome" | "any maskable";
}

export interface WebManifestShortcut {
  name: string;
  short_name?: string;
  description?: string;
  url: string;
  icons?: WebManifestIcon[];
}

export interface WebManifestScreenshot {
  src: string;
  sizes?: string;
  type?: string;
  label?: string;
  form_factor?: "narrow" | "wide";
}

export interface WebManifestOptions {
  name: string;
  short_name?: string;
  description?: string;
  id?: string;
  start_url?: string;
  scope?: string;
  display?: "fullscreen" | "standalone" | "minimal-ui" | "browser";
  orientation?: "any" | "natural" | "landscape" | "portrait";
  background_color?: string;
  theme_color?: string;
  lang?: string;
  dir?: "ltr" | "rtl" | "auto";
  categories?: string[];
  icons?: WebManifestIcon[];
  shortcuts?: WebManifestShortcut[];
  screenshots?: WebManifestScreenshot[];
}

export interface WebManifest extends WebManifestOptions {
  short_name: string;
  id: string;
  start_url: string;
  scope: string;
  display: "fullscreen" | "standalone" | "minimal-ui" | "browser";
}

export type CacheStrategy =
  | "cache-first"
  | "network-first"
  | "stale-while-revalidate"
  | "network-only";

export interface ServiceWorkerRule {
  /** Pathname prefix matched with `url.pathname.startsWith(match)`. */
  match: string;
  strategy: CacheStrategy;
  cacheName?: string;
}

export interface ServiceWorkerOptions {
  /** Cache prefix bumped on deploys to evict older caches. Defaults to "persei-v1". */
  cacheVersion?: string;
  /** URLs precached during the install event. */
  precache?: string[];
  /** URL served when a navigation request fails offline. */
  offlineUrl?: string;
  /** Enable a built-in offline fallback route served by `pwa()`. */
  offlinePage?: boolean;
  /** Custom HTML for the built-in offline fallback route. */
  offlineHtml?: string;
  /** Path-prefix caching rules evaluated in order. */
  rules?: ServiceWorkerRule[];
  /** Navigation fetch behavior. Defaults to "network-first". */
  navigationStrategy?: "network-first" | "network-only";
  /** Extra JavaScript appended to the generated service worker (for push handlers, etc.). */
  extraCode?: string;
}

export interface ServiceWorkerFileOptions {
  /** Path to a JavaScript service worker file on disk. */
  file: string;
}

export interface PwaOptions {
  manifest: WebManifestOptions | WebManifest;
  /** URL path for the web app manifest. Defaults to "/manifest.webmanifest". */
  manifestPath?: string;
  /** URL path for the service worker script. Defaults to "/sw.js". */
  swPath?: string;
  /** URL path for the client registration script. Defaults to "/_persei/pwa-register.js". */
  registerPath?: string;
  /** Path to a JS file (`"./public/sw.js"` or `{ file }`), raw JS source, generator options, or `false`. */
  serviceWorker?: ServiceWorkerOptions | ServiceWorkerFileOptions | string | false;
}

export interface PwaHeadOptions {
  title?: string;
  themeColor?: string;
  icon?: string;
  manifestPath?: string;
  registerPath?: string | false;
  statusBarStyle?: "default" | "black" | "black-translucent";
}

function normalizeIcon(icon: WebManifestIcon): WebManifestIcon {
  const type = icon.type ?? inferImageMime(icon.src);
  return type ? { ...icon, type } : { ...icon };
}

function inferImageMime(src: string): string | undefined {
  const clean = src.split("?")[0].split("#")[0];
  const mime = getMimeType(clean);
  return mime.startsWith("image/") ? mime : undefined;
}

/** Build a normalized Web App Manifest object with installable PWA defaults. */
export function createWebManifest(options: WebManifestOptions): WebManifest {
  const startUrl = options.start_url ?? "/";
  const manifest: WebManifest = {
    name: options.name,
    short_name: options.short_name ?? options.name,
    ...(options.description !== undefined ? { description: options.description } : {}),
    id: options.id ?? startUrl,
    start_url: startUrl,
    scope: options.scope ?? "/",
    display: options.display ?? "standalone",
    ...(options.orientation !== undefined ? { orientation: options.orientation } : {}),
    ...(options.background_color !== undefined ? { background_color: options.background_color } : {}),
    ...(options.theme_color !== undefined ? { theme_color: options.theme_color } : {}),
    ...(options.lang !== undefined ? { lang: options.lang } : {}),
    ...(options.dir !== undefined ? { dir: options.dir } : {}),
    ...(options.categories ? { categories: [...options.categories] } : {}),
    ...(options.icons ? { icons: options.icons.map(normalizeIcon) } : {}),
    ...(options.shortcuts
      ? {
        shortcuts: options.shortcuts.map((shortcut) => ({
          ...shortcut,
          ...(shortcut.icons ? { icons: shortcut.icons.map(normalizeIcon) } : {}),
        })),
      }
      : {}),
    ...(options.screenshots
      ? {
        screenshots: options.screenshots.map((shot) => {
          const type = shot.type ?? inferImageMime(shot.src);
          return type ? { ...shot, type } : { ...shot };
        }),
      }
      : {}),
  };
  return manifest;
}

/** Serialize a Web App Manifest to formatted JSON. */
export function serializeWebManifest(manifest: WebManifestOptions | WebManifest): string {
  return JSON.stringify(createWebManifest(manifest), null, 2);
}

/** Generate a standalone service worker script with precaching and declarative route rules. */
export function createServiceWorker(options: ServiceWorkerOptions = {}): string {
  const version = options.cacheVersion ?? "persei-v1";
  const staticCache = `${version}-static`;
  const offlineUrl = options.offlineUrl ?? (options.offlinePage || options.offlineHtml ? "/_persei/offline.html" : null);
  const precacheSet = new Set(options.precache ?? []);
  if (offlineUrl) precacheSet.add(offlineUrl);
  const precache = Array.from(precacheSet);
  const navStrategy = options.navigationStrategy ?? "network-first";
  const rules = (options.rules ?? []).map((rule) => ({
    match: rule.match,
    strategy: rule.strategy,
    cacheName: rule.cacheName ? `${version}-${rule.cacheName}` : staticCache,
  }));

  const lines = [
    "// Generated by Persei PWA.",
    `const VERSION = ${JSON.stringify(version)};`,
    `const STATIC_CACHE = ${JSON.stringify(staticCache)};`,
    `const PRECACHE_URLS = ${JSON.stringify(precache)};`,
    `const OFFLINE_URL = ${JSON.stringify(offlineUrl)};`,
    `const NAV_STRATEGY = ${JSON.stringify(navStrategy)};`,
    `const RULES = ${JSON.stringify(rules)};`,
    "",
    'self.addEventListener("install", (event) => {',
    "  event.waitUntil(",
    "    (PRECACHE_URLS.length > 0",
    "      ? caches.open(STATIC_CACHE).then((cache) => cache.addAll(PRECACHE_URLS))",
    "      : Promise.resolve()",
    "    ).then(() => self.skipWaiting()),",
    "  );",
    "});",
    "",
    'self.addEventListener("activate", (event) => {',
    "  event.waitUntil(",
    "    caches.keys()",
    "      .then((names) => Promise.all(names.filter((name) => !name.startsWith(VERSION)).map((name) => caches.delete(name))))",
    "      .then(() => self.clients.claim()),",
    "  );",
    "});",
    "",
    'self.addEventListener("fetch", (event) => {',
    "  const request = event.request;",
    '  if (request.method !== "GET") return;',
    "  const url = new URL(request.url);",
    "  if (url.origin !== self.location.origin) return;",
    "",
    '  if (request.mode === "navigate") {',
    '    if (NAV_STRATEGY === "network-only") {',
    "      if (OFFLINE_URL) {",
    "        event.respondWith(fetch(request).catch(() => caches.match(OFFLINE_URL)));",
    "      }",
    "      return;",
    "    }",
    "    event.respondWith(",
    "      fetch(request).catch(async () => {",
    "        const cached = await caches.match(request);",
    "        if (cached) return cached;",
    "        if (OFFLINE_URL) return caches.match(OFFLINE_URL);",
    "        return Response.error();",
    "      }),",
    "    );",
    "    return;",
    "  }",
    "",
    "  for (const rule of RULES) {",
    "    if (!url.pathname.startsWith(rule.match)) continue;",
    '    if (rule.strategy === "network-only") return;',
    '    if (rule.strategy === "cache-first") {',
    "      event.respondWith(cacheFirst(request, rule.cacheName));",
    "      return;",
    "    }",
    '    if (rule.strategy === "stale-while-revalidate") {',
    "      event.respondWith(staleWhileRevalidate(request, rule.cacheName));",
    "      return;",
    "    }",
    "    event.respondWith(networkFirst(request, rule.cacheName));",
    "    return;",
    "  }",
    "});",
    "",
    "async function cacheFirst(request, cacheName) {",
    "  const cache = await caches.open(cacheName);",
    "  const cached = await cache.match(request);",
    "  if (cached) return cached;",
    "  const response = await fetch(request);",
    "  if (response.ok) cache.put(request, response.clone());",
    "  return response;",
    "}",
    "",
    "async function networkFirst(request, cacheName) {",
    "  const cache = await caches.open(cacheName);",
    "  try {",
    "    const response = await fetch(request);",
    "    if (response.ok) cache.put(request, response.clone());",
    "    return response;",
    "  } catch (error) {",
    "    const cached = await cache.match(request);",
    "    if (cached) return cached;",
    "    throw error;",
    "  }",
    "}",
    "",
    "async function staleWhileRevalidate(request, cacheName) {",
    "  const cache = await caches.open(cacheName);",
    "  const cached = await cache.match(request);",
    "  const fetched = fetch(request).then((response) => {",
    "    if (response.ok) cache.put(request, response.clone());",
    "    return response;",
    "  });",
    "  return cached || fetched;",
    "}",
  ];

  if (options.extraCode) {
    lines.push("", options.extraCode);
  }

  return `${lines.join("\n")}\n`;
}

/** Client-side JavaScript snippet that registers the service worker. */
export function serviceWorkerRegisterScript(swPath = "/sw.js", scope?: string): string {
  const opts = scope ? `, { scope: ${JSON.stringify(scope)} }` : "";
  return `if ("serviceWorker" in navigator) {\n  window.addEventListener("load", () => {\n    navigator.serviceWorker.register(${JSON.stringify(swPath)}${opts}).catch(() => {});\n  });\n}\n`;
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function defaultOfflineHtml(title: string, bg: string, fg: string): string {
  const safeTitle = escapeAttr(title);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeTitle} Offline</title>
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: ${bg}; color: ${fg}; font: 15px/1.5 system-ui, sans-serif; }
    main { text-align: center; padding: 2rem; max-width: 26rem; }
    h1 { margin: 0 0 0.5rem; font-size: 1.25rem; }
    p { margin: 0 0 1.25rem; opacity: 0.75; }
    button { padding: 0.5rem 1rem; border-radius: 6px; border: 1px solid currentColor; background: transparent; color: inherit; cursor: pointer; font: inherit; }
  </style>
</head>
<body>
  <main>
    <h1>You are offline</h1>
    <p>${safeTitle} needs a connection to load this page.</p>
    <button type="button" onclick="location.reload()">Try again</button>
  </main>
</body>
</html>`;
}

/** Middleware that serves the Web App Manifest, service worker, registration script, and optional offline page. */
export function pwa<S extends object = State>(options: PwaOptions): Middleware<S> {
  const manifest = createWebManifest(options.manifest);
  const manifestJson = JSON.stringify(manifest, null, 2);
  const manifestPath = options.manifestPath ?? "/manifest.webmanifest";
  const swPath = options.swPath ?? "/sw.js";
  const registerPath = options.registerPath ?? "/_persei/pwa-register.js";

  let swSource: string | null = null;
  let swFile: string | null = null;
  let offlineUrl: string | null = null;
  let offlineHtml: string | null = null;

  if (options.serviceWorker !== false) {
    if (typeof options.serviceWorker === "string") {
      if (!options.serviceWorker.includes("\n") && /\.(m?js)$/.test(options.serviceWorker.trim())) {
        swFile = options.serviceWorker.trim();
      } else {
        swSource = options.serviceWorker;
      }
    } else if (options.serviceWorker && "file" in options.serviceWorker) {
      swFile = options.serviceWorker.file;
    } else {
      const swOpts = options.serviceWorker ?? {};
      if (swOpts.offlinePage || swOpts.offlineHtml) {
        offlineUrl = swOpts.offlineUrl ?? "/_persei/offline.html";
        offlineHtml = swOpts.offlineHtml ??
          defaultOfflineHtml(
            manifest.name,
            manifest.background_color ?? "#040505",
            "#d7dae0",
          );
      }
      swSource = createServiceWorker({
        ...swOpts,
        ...(offlineUrl ? { offlineUrl } : {}),
      });
    }
  }

  const hasSw = swSource !== null || swFile !== null;
  const registerJs = hasSw ? serviceWorkerRegisterScript(swPath, manifest.scope) : null;

  return (ctx, next) => {
    if (ctx.method !== "GET" && ctx.method !== "HEAD") return next();

    if (ctx.path === manifestPath) {
      ctx.response = new Response(ctx.method === "HEAD" ? null : manifestJson, {
        headers: {
          "content-type": "application/manifest+json; charset=utf-8",
          "cache-control": "public, max-age=3600",
        },
      });
      return;
    }

    if (hasSw && ctx.path === swPath) {
      const body = ctx.method === "HEAD"
        ? null
        : (swFile !== null ? readTextFileSync(swFile) : swSource);
      ctx.response = new Response(body, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "no-cache",
          "service-worker-allowed": manifest.scope,
        },
      });
      return;
    }

    if (registerJs !== null && ctx.path === registerPath) {
      ctx.response = new Response(ctx.method === "HEAD" ? null : registerJs, {
        headers: {
          "content-type": "text/javascript; charset=utf-8",
          "cache-control": "public, max-age=3600",
        },
      });
      return;
    }

    if (offlineUrl !== null && offlineHtml !== null && ctx.path === offlineUrl) {
      ctx.response = new Response(ctx.method === "HEAD" ? null : offlineHtml, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
        },
      });
      return;
    }

    return next();
  };
}

/** HTML `<head>` tags string for installable PWAs built with template strings. */
export function pwaHeadTags(options: PwaHeadOptions = {}): string {
  const manifestPath = options.manifestPath ?? "/manifest.webmanifest";
  const registerPath = options.registerPath === false ? null : (options.registerPath ?? "/_persei/pwa-register.js");
  const statusBarStyle = options.statusBarStyle ?? "black-translucent";

  const tags = [
    `<link rel="manifest" href="${escapeAttr(manifestPath)}" />`,
    '<meta name="mobile-web-app-capable" content="yes" />',
    '<meta name="apple-mobile-web-app-capable" content="yes" />',
    `<meta name="apple-mobile-web-app-status-bar-style" content="${escapeAttr(statusBarStyle)}" />`,
  ];
  if (options.themeColor) {
    tags.push(`<meta name="theme-color" content="${escapeAttr(options.themeColor)}" />`);
  }
  if (options.title) {
    tags.push(`<meta name="apple-mobile-web-app-title" content="${escapeAttr(options.title)}" />`);
  }
  if (options.icon) {
    tags.push(`<link rel="icon" href="${escapeAttr(options.icon)}" />`);
    tags.push(`<link rel="apple-touch-icon" href="${escapeAttr(options.icon)}" />`);
  }
  if (registerPath) {
    tags.push(`<script type="module" src="${escapeAttr(registerPath)}"></script>`);
  }
  return tags.join("\n");
}

/** Preact JSX component that renders PWA manifest, meta, icon, and registration tags inside `<head>`. */
export function PwaManifest(props: PwaHeadOptions) {
  const manifestPath = props.manifestPath ?? "/manifest.webmanifest";
  const registerPath = props.registerPath === false ? null : (props.registerPath ?? "/_persei/pwa-register.js");
  const statusBarStyle = props.statusBarStyle ?? "black-translucent";

  return h(
    Fragment,
    null,
    h("link", { rel: "manifest", href: manifestPath }),
    h("meta", { name: "mobile-web-app-capable", content: "yes" }),
    h("meta", { name: "apple-mobile-web-app-capable", content: "yes" }),
    h("meta", { name: "apple-mobile-web-app-status-bar-style", content: statusBarStyle }),
    props.themeColor ? h("meta", { name: "theme-color", content: props.themeColor }) : null,
    props.title ? h("meta", { name: "apple-mobile-web-app-title", content: props.title }) : null,
    props.icon ? h("link", { rel: "icon", href: props.icon }) : null,
    props.icon ? h("link", { rel: "apple-touch-icon", href: props.icon }) : null,
    registerPath ? h("script", { type: "module", src: registerPath }) : null,
  );
}
