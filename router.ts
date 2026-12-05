// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { badRequest } from "./errors.ts";
import type { Context } from "./context.ts";
import type { HttpMethod, Middleware, Next, RouteParams, State } from "./types.ts";

type Segment =
  | { kind: "static"; value: string }
  | { kind: "param"; name: string }
  | { kind: "wildcard"; name: string };

interface Layer<S extends object> {
  method: HttpMethod | "ALL";
  /** Segment-matched route, e.g. `/users/:id`. Mutually exclusive with `test`. */
  segments?: Segment[];
  /** Prefix/predicate-matched middleware, e.g. `use("/admin", mw)`. */
  test?: (path: string) => boolean;
  handlers: Middleware<S>[];
}

function decodePart(value: string): string {
  for (let index = 0; index < value.length; index++) {
    if (value[index] !== "%") continue;
    if (!/^[0-9a-f]{2}$/i.test(value.slice(index + 1, index + 3))) {
      throw badRequest("Malformed route parameter");
    }
    index += 2;
  }
  try { return decodeURIComponent(value); } catch { throw badRequest("Malformed route parameter"); }
}

function splitPath(path: string): string[] {
  return path.split("/").filter((s) => s.length > 0);
}

function compileSegments(pattern: string): Segment[] {
  return splitPath(pattern).map((part): Segment => {
    if (part.startsWith(":")) return { kind: "param", name: part.slice(1) };
    if (part === "*") return { kind: "wildcard", name: "wildcard" };
    if (part.startsWith("*")) return { kind: "wildcard", name: part.slice(1) };
    return { kind: "static", value: part };
  });
}

function matchSegments(segments: Segment[], pathParts: string[]): Record<string, string> | null {
  const params: Record<string, string> = {};
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg.kind === "wildcard") {
      params[seg.name] = pathParts.slice(i).map(decodePart).join("/");
      return params;
    }
    const part = pathParts[i];
    if (part === undefined) return null;
    if (seg.kind === "static") {
      if (seg.value !== part) return null;
    } else {
      params[seg.name] = decodePart(part);
    }
  }
  return pathParts.length === segments.length ? params : null;
}

function normalizePrefix(prefix: string): string {
  if (prefix === "" || prefix === "/") return "";
  return prefix.startsWith("/") ? prefix.replace(/\/+$/, "") : `/${prefix}`.replace(/\/+$/, "");
}

/** Standard "onion" middleware composition: each layer wraps the next. */
type Composed<S extends object> = (ctx: Context<S>, next: Next) => Promise<void>;

function compose<S extends object>(layers: Middleware<S>[]): Composed<S> {
  return function composed(ctx: Context<S>, next: Next): Promise<void> {
    let lastIndex = -1;

    function dispatch(index: number): Promise<void> {
      if (index <= lastIndex) {
        return Promise.reject(new Error("next() called multiple times in one middleware"));
      }
      lastIndex = index;
      const fn = index === layers.length ? next : layers[index];
      if (!fn) return Promise.resolve();
      return Promise.resolve()
        .then(() => fn(ctx, () => dispatch(index + 1)))
        .then((result) => {
          if (result instanceof Response) ctx.response = result;
        });
    }

    return dispatch(0);
  };
}

/** Matches method + path patterns (`:param`, `*rest`) to handlers, with middleware and mounted sub-routers. */
function isRouter<S extends object>(value: unknown): value is Router<S> {
  // Duck-typed: `instanceof` fails when a class is reached via both import and re-export
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { dispatch?: unknown }).dispatch === "function" &&
    typeof (value as { use?: unknown }).use === "function"
  );
}

export class Router<S extends object = State> {
  #layers: Layer<S>[] = [];
  #compiled: Composed<S> | null = null;

  #addLayer(layer: Layer<S>): this {
    this.#layers.push(layer);
    this.#compiled = null;
    return this;
  }

  route<Path extends string>(method: HttpMethod | "ALL", pattern: Path, ...handlers: Middleware<S, RouteParams<Path>>[]): this {
    return this.#addLayer({ method, segments: compileSegments(pattern), handlers: handlers as Middleware<S>[] });
  }

  get<Path extends string>(pattern: Path, ...handlers: Middleware<S, RouteParams<Path>>[]): this {
    return this.route("GET", pattern, ...handlers);
  }
  post<Path extends string>(pattern: Path, ...handlers: Middleware<S, RouteParams<Path>>[]): this {
    return this.route("POST", pattern, ...handlers);
  }
  put<Path extends string>(pattern: Path, ...handlers: Middleware<S, RouteParams<Path>>[]): this {
    return this.route("PUT", pattern, ...handlers);
  }
  patch<Path extends string>(pattern: Path, ...handlers: Middleware<S, RouteParams<Path>>[]): this {
    return this.route("PATCH", pattern, ...handlers);
  }
  delete<Path extends string>(pattern: Path, ...handlers: Middleware<S, RouteParams<Path>>[]): this {
    return this.route("DELETE", pattern, ...handlers);
  }
  all<Path extends string>(pattern: Path, ...handlers: Middleware<S, RouteParams<Path>>[]): this {
    return this.route("ALL", pattern, ...handlers);
  }

  /**
   * Register middleware. Three shapes:
   *   use(mw, ...more)            - runs on every request
   *   use("/prefix", mw, ...more) - runs only when path starts with prefix
   *   use("/prefix", subRouter)   - mounts a Router; sub-routes are matched
   *                                 against the path with the prefix stripped
   */
  use(...args: [Middleware<S>, ...Middleware<S>[]] | [string, ...Middleware<S>[]] | [string, Router<S>]): this {
    if (typeof args[0] === "function") {
      return this.#addLayer({ method: "ALL", handlers: args as Middleware<S>[] });
    }
    const [prefix, ...rest] = args as [string, ...(Middleware<S> | Router<S>)[]];
    if (rest.length === 1 && isRouter<S>(rest[0])) {
      return this.#mount(prefix, rest[0]);
    }
    const norm = normalizePrefix(prefix);
    return this.#addLayer({
      method: "ALL",
      test: (path) => norm === "" || path === norm || path.startsWith(`${norm}/`),
      handlers: rest as Middleware<S>[],
    });
  }

  #mount(prefix: string, sub: Router<S>): this {
    const norm = normalizePrefix(prefix);
    const mountMiddleware: Middleware<S> = async (ctx, next) => {
      const full = ctx.path;
      const matches = norm === "" || full === norm || full.startsWith(`${norm}/`);
      if (!matches) return next();
      const remainder = norm === "" ? full : full === norm ? "/" : full.slice(norm.length) || "/";
      const previousPath = ctx.path;
      ctx.path = remainder;
      try {
        await sub.dispatch(ctx, async () => {
          ctx.path = previousPath;
          await next();
        });
      } finally {
        ctx.path = previousPath;
      }
    };
    return this.#addLayer({ method: "ALL", handlers: [mountMiddleware] });
  }

  #build(): Composed<S> {
    if (this.#compiled) return this.#compiled;
    const wrapped = this.#layers.map((layer): Middleware<S> => {
      return async (ctx, next) => {
        if (layer.method !== "ALL" && layer.method !== ctx.method) return next();
        if (layer.segments) {
          const params = matchSegments(layer.segments, splitPath(ctx.path));
          if (!params) return next();
          Object.assign(ctx.params, params);
        } else if (layer.test && !layer.test(ctx.path)) {
          return next();
        }
        return compose(layer.handlers)(ctx, next);
      };
    });
    this.#compiled = compose(wrapped);
    return this.#compiled;
  }

  /** Run this router's chain against `ctx`, falling through to `next` if nothing terminates it. */
  dispatch(ctx: Context<S>, next: Next): Promise<void> {
    return this.#build()(ctx, next);
  }
}
