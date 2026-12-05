// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Middleware, State } from "./types.ts";

/** Logs `METHOD path -> status (Nms)` for every request once it completes. */
export function logger<S extends object = State>(): Middleware<S> {
  return async (ctx, next) => {
    const start = performance.now();
    await next();
    // Nova: toFixed can panic on some floats, so round manually
    const ms = Math.round((performance.now() - start) * 10) / 10;
    const status = ctx.response?.status ?? "-";
    console.log(`${ctx.method} ${ctx.path} -> ${status} (${ms}ms)`);
  };
}

export interface CorsOptions {
  /** Allowed origin(s), or a predicate. Defaults to "*". */
  origin?: string | string[] | ((origin: string) => boolean);
  methods?: string[];
  headers?: string[];
  credentials?: boolean;
}

function resolveOrigin(options: CorsOptions, requestOrigin: string | null): string | null {
  const origin = options.origin ?? "*";
  if (origin === "*") return requestOrigin ? "*" : null;
  if (!requestOrigin) return null;
  if (typeof origin === "function") return origin(requestOrigin) ? requestOrigin : null;
  if (Array.isArray(origin)) return origin.includes(requestOrigin) ? requestOrigin : null;
  return origin === requestOrigin ? requestOrigin : null;
}

/** Basic CORS support: answers preflight `OPTIONS` and annotates real responses. */
export function cors<S extends object = State>(options: CorsOptions = {}): Middleware<S> {
  const methods = options.methods ?? ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];
  const headers = options.headers ?? ["Content-Type", "Authorization"];

  return async (ctx, next) => {
    const requestOrigin = ctx.req.headers.get("origin");
    const allowOrigin = resolveOrigin(options, requestOrigin);

    if (ctx.method === "OPTIONS") {
      const resHeaders = new Headers();
      if (allowOrigin) resHeaders.set("Access-Control-Allow-Origin", allowOrigin);
      resHeaders.set("Access-Control-Allow-Methods", methods.join(", "));
      resHeaders.set("Access-Control-Allow-Headers", headers.join(", "));
      if (options.credentials) resHeaders.set("Access-Control-Allow-Credentials", "true");
      ctx.response = new Response(null, { status: 204, headers: resHeaders });
      return;
    }

    await next();

    if (allowOrigin && ctx.response) {
      ctx.response.headers.set("Access-Control-Allow-Origin", allowOrigin);
      if (options.credentials) ctx.response.headers.set("Access-Control-Allow-Credentials", "true");
    }
  };
}
