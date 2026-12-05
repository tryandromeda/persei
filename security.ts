// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { badRequest, forbidden, HttpError } from "./errors.ts";
import type { Middleware, State } from "./types.ts";

export interface CsrfOptions {
  allowedOrigins?: readonly string[];
}

/** Require a trusted Origin or Referer for requests that can change state. */
export function csrf<S extends object = State>(options: CsrfOptions = {}): Middleware<S> {
  const allowed = new Set(options.allowedOrigins ?? []);
  return (ctx, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(ctx.method)) return next();
    let origin = ctx.req.headers.get("origin");
    if (!origin) {
      const referer = ctx.req.headers.get("referer");
      if (referer) {
        try { origin = new URL(referer).origin; } catch { throw forbidden("Invalid request origin"); }
      }
    }
    if (!origin || origin === "null" || (origin !== ctx.url.origin && !allowed.has(origin))) {
      throw forbidden("Untrusted request origin");
    }
    return next();
  };
}

/** Count actual body bytes before handing a bounded body to downstream handlers. */
export function bodyLimit<S extends object = State>(maxBytes: number): Middleware<S> {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) {
    throw new TypeError("Body limit must be a nonnegative safe integer");
  }
  return async (ctx, next) => {
    const length = ctx.req.headers.get("content-length");
    if (length !== null) {
      if (!/^\d+$/.test(length)) throw badRequest("Invalid Content-Length");
      if (Number(length) > maxBytes) throw new HttpError(413);
    }
    if (!ctx.req.body) return next();
    const reader = ctx.req.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) {
          await reader.cancel();
          throw new HttpError(413);
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    const request = new Request(ctx.req, { body: bytes });
    Object.defineProperty(request, "headers", { value: ctx.req.headers });
    ctx.req = request;
    return next();
  };
}
