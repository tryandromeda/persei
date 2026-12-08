// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A small web framework on Andromeda's built-in Web APIs.
//
// Nova: one `export ... from` per specifier, and no `export type ... from`. Import types from types.ts directly.

export { App } from "./app.ts";
export { Router } from "./router.ts";
export { Context } from "./context.ts";
export { serveStatic } from "./static.ts";
export { cors, logger } from "./middleware.ts";
export { MemorySessionStore, session } from "./session.ts";
export { CookieJar, parseCookies, serializeCookie, signValue, unsignValue } from "./cookies.ts";
export {
  badRequest,
  conflict,
  forbidden,
  HttpError,
  internalError,
  isHttpError,
  notFound,
  tooManyRequests,
  unauthorized,
  unprocessable,
} from "./errors.ts";
export { clientIp, MemoryRateLimitStore, rateLimit } from "./rate-limit.ts";
export { getMimeType } from "./mime.ts";
export { h, island, isVNode, renderToString } from "./jsx.ts";
export { hydrationRuntime, hydrationScriptSrc, hydrationScriptTag, preactImportMap, preactImportMapJson } from "./hydration.ts";
export { renderMarkdown } from "./markdown.ts";
export { fileRoutes } from "./file-router.ts";
export { buildIslands, defineIslands } from "./islands.ts";

export { csrf, bodyLimit } from "./security.ts";
export { validate, ValidationError } from "./validation.ts";
export { parseAssetManifest, loadAssetManifest } from "./assets.ts";
export {
  createServiceWorker,
  createWebManifest,
  pwa,
  PwaManifest,
  pwaHeadTags,
  serializeWebManifest,
  serviceWorkerRegisterScript,
} from "./pwa.ts";
export {
  auth,
  buildAuthorizeUrl,
  createPkcePair,
  discordProvider,
  githubProvider,
  googleProvider,
  hashPassword,
  needsRehash,
  oauth2Routes,
  requireAuth,
  requireRole,
  signIn,
  signOut,
  timingSafeEqual,
  verifyPassword,
} from "./auth.ts";
