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

interface ParamBinding {
  index: number;
  name: string;
}

interface RouteEntry<S extends object> {
  order: number;
  params: ParamBinding[] | null;
  wildcard: ParamBinding | null;
  handler: Composed<S>;
}

interface TrieNode<S extends object> {
  statics: Map<string, TrieNode<S>> | null;
  param: TrieNode<S> | null;
  wildcards: RouteEntry<S>[] | null;
  routes: RouteEntry<S>[] | null;
}

function createNode<S extends object>(): TrieNode<S> {
  return { statics: null, param: null, wildcards: null, routes: null };
}

function decodePart(value: string): string {
  if (value.indexOf("%") === -1) return value;
  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) !== 37) continue;
    if (!/^[0-9a-f]{2}$/i.test(value.slice(index + 1, index + 3))) {
      throw badRequest("Malformed route parameter");
    }
    index += 2;
  }
  try { return decodeURIComponent(value); } catch { throw badRequest("Malformed route parameter"); }
}

function splitPath(path: string): string[] {
  const parts: string[] = [];
  const len = path.length;
  let start = 0;
  for (let i = 0; i <= len; i++) {
    if (i === len || path.charCodeAt(i) === 47) {
      if (i > start) parts.push(path.slice(start, i));
      start = i + 1;
    }
  }
  return parts;
}

function compileSegments(pattern: string): Segment[] {
  return splitPath(pattern).map((part): Segment => {
    if (part.startsWith(":")) return { kind: "param", name: part.slice(1) };
    if (part === "*") return { kind: "wildcard", name: "wildcard" };
    if (part.startsWith("*")) return { kind: "wildcard", name: part.slice(1) };
    return { kind: "static", value: part };
  });
}

function normalizePrefix(prefix: string): string {
  if (prefix === "" || prefix === "/") return "";
  return prefix.startsWith("/") ? prefix.replace(/\/+$/, "") : `/${prefix}`.replace(/\/+$/, "");
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof (value as PromiseLike<unknown>).then === "function"
  );
}

/** Standard "onion" middleware composition where each layer wraps the next. */
type Composed<S extends object> = (ctx: Context<S>, next: Next) => Promise<void>;

function compose<S extends object>(layers: Middleware<S>[]): Composed<S> {
  if (layers.length === 0) {
    return (_ctx, next) => next();
  }
  if (layers.length === 1) {
    const fn = layers[0];
    return function composedSingle(ctx: Context<S>, next: Next): Promise<void> {
      let called = false;
      try {
        const result = fn(ctx, () => {
          if (called) {
            return Promise.reject(new Error("next() called multiple times in one middleware"));
          }
          called = true;
          return next();
        });
        if (isThenable(result)) {
          return Promise.resolve(result).then((value) => {
            if (value instanceof Response) ctx.response = value;
          });
        }
        if (result instanceof Response) ctx.response = result;
        return Promise.resolve();
      } catch (err) {
        return Promise.reject(err);
      }
    };
  }

  return function composed(ctx: Context<S>, next: Next): Promise<void> {
    let lastIndex = -1;

    function dispatch(index: number): Promise<void> {
      if (index <= lastIndex) {
        return Promise.reject(new Error("next() called multiple times in one middleware"));
      }
      lastIndex = index;
      const fn = index === layers.length ? next : layers[index];
      if (!fn) return Promise.resolve();
      try {
        const result = fn(ctx, () => dispatch(index + 1));
        if (isThenable(result)) {
          return Promise.resolve(result).then((value) => {
            if (value instanceof Response) ctx.response = value;
          });
        }
        if (result instanceof Response) ctx.response = result;
        return Promise.resolve();
      } catch (err) {
        return Promise.reject(err);
      }
    }

    return dispatch(0);
  };
}

function applyParams<S extends object>(ctx: Context<S>, entry: RouteEntry<S>, parts: string[]): void {
  const params = ctx.params as Record<string, string>;
  if (entry.params) {
    for (let i = 0; i < entry.params.length; i++) {
      const binding = entry.params[i];
      params[binding.name] = decodePart(parts[binding.index]);
    }
  }
  if (entry.wildcard) {
    const start = entry.wildcard.index;
    let joined = "";
    for (let i = start; i < parts.length; i++) {
      if (i > start) joined += "/";
      joined += decodePart(parts[i]);
    }
    params[entry.wildcard.name] = joined;
  }
}

function collectMatches<S extends object>(
  node: TrieNode<S>,
  parts: string[],
  depth: number,
  out: RouteEntry<S>[],
): void {
  if (node.wildcards) {
    for (let i = 0; i < node.wildcards.length; i++) {
      out.push(node.wildcards[i]);
    }
  }
  if (depth === parts.length) {
    if (node.routes) {
      for (let i = 0; i < node.routes.length; i++) {
        out.push(node.routes[i]);
      }
    }
    return;
  }
  const part = parts[depth];
  if (node.statics) {
    const child = node.statics.get(part);
    if (child) collectMatches(child, parts, depth + 1, out);
  }
  if (node.param) {
    collectMatches(node.param, parts, depth + 1, out);
  }
}

function compileRouteTable<S extends object>(layers: Layer<S>[]): Middleware<S> {
  const tries = new Map<string, TrieNode<S>>();
  const staticOnly = new Map<string, Map<string, RouteEntry<S>[]>>();
  const hasDynamic = new Set<string>();

  for (let order = 0; order < layers.length; order++) {
    const layer = layers[order];
    const segments = layer.segments!;
    let root = tries.get(layer.method);
    if (!root) {
      root = createNode<S>();
      tries.set(layer.method, root);
    }

    let node = root;
    let params: ParamBinding[] | null = null;
    let wildcard: ParamBinding | null = null;
    let isStatic = true;

    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.kind === "wildcard") {
        wildcard = { index: i, name: seg.name };
        isStatic = false;
        break;
      }
      if (seg.kind === "static") {
        if (!node.statics) node.statics = new Map();
        let nextNode = node.statics.get(seg.value);
        if (!nextNode) {
          nextNode = createNode<S>();
          node.statics.set(seg.value, nextNode);
        }
        node = nextNode;
      } else {
        isStatic = false;
        if (!params) params = [];
        params.push({ index: i, name: seg.name });
        if (!node.param) node.param = createNode<S>();
        node = node.param;
      }
    }

    const entry: RouteEntry<S> = {
      order,
      params,
      wildcard,
      handler: compose(layer.handlers),
    };

    if (wildcard) {
      if (!node.wildcards) node.wildcards = [];
      node.wildcards.push(entry);
    } else {
      if (!node.routes) node.routes = [];
      node.routes.push(entry);
    }

    if (isStatic) {
      const staticPath = segments.length === 0 ? "/" : `/${segments.map((s) => (s as { value: string }).value).join("/")}`;
      let methodMap = staticOnly.get(layer.method);
      if (!methodMap) {
        methodMap = new Map();
        staticOnly.set(layer.method, methodMap);
      }
      let list = methodMap.get(staticPath);
      if (!list) {
        list = [];
        methodMap.set(staticPath, list);
      }
      list.push(entry);
    } else {
      hasDynamic.add(layer.method);
    }
  }

  const allTrie = tries.get("ALL") ?? null;
  const allDynamic = hasDynamic.has("ALL");

  return function dispatchRouteTable(ctx: Context<S>, next: Next): Promise<void> {
    const method = ctx.method;
    const methodTrie = tries.get(method) ?? null;
    if (!methodTrie && !allTrie) return next();

    // Fast path for exact static routes when no dynamic routes exist for this method.
    if (!allDynamic && !hasDynamic.has(method) && !allTrie) {
      const entries = staticOnly.get(method)?.get(ctx.path);
      if (entries) {
        if (entries.length === 1) {
          return entries[0].handler(ctx, next);
        }
        return dispatchEntries(entries, ctx, null, next);
      }
    }

    const parts = splitPath(ctx.path);
    const matched: RouteEntry<S>[] = [];
    if (methodTrie) collectMatches(methodTrie, parts, 0, matched);
    if (allTrie) collectMatches(allTrie, parts, 0, matched);

    if (matched.length === 0) return next();
    if (matched.length === 1) {
      const entry = matched[0];
      if (entry.params || entry.wildcard) {
        try {
          applyParams(ctx, entry, parts);
        } catch (err) {
          return Promise.reject(err);
        }
      }
      return entry.handler(ctx, next);
    }

    matched.sort((a, b) => a.order - b.order);
    return dispatchEntries(matched, ctx, parts, next);
  };
}

function dispatchEntries<S extends object>(
  entries: RouteEntry<S>[],
  ctx: Context<S>,
  parts: string[] | null,
  next: Next,
): Promise<void> {
  function run(index: number): Promise<void> {
    if (index >= entries.length) return next();
    const entry = entries[index];
    if (parts && (entry.params || entry.wildcard)) {
      try {
        applyParams(ctx, entry, parts);
      } catch (err) {
        return Promise.reject(err);
      }
    }
    return entry.handler(ctx, () => run(index + 1));
  }
  return run(0);
}

/** Matches method and path patterns (`:param`, `*rest`) to handlers, with middleware and mounted sub-routers. */
function isRouter<S extends object>(value: unknown): value is Router<S> {
  // Duck-typed because instanceof fails when a class is reached via both import and re-export.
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
   * Register middleware. Three shapes are supported.
   *   use(mw, ...more) runs on every request.
   *   use("/prefix", mw, ...more) runs only when path starts with prefix.
   *   use("/prefix", subRouter) mounts a Router with the prefix stripped.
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
    const steps: Middleware<S>[] = [];
    let routeBatch: Layer<S>[] = [];

    const flushRoutes = () => {
      if (routeBatch.length === 0) return;
      steps.push(compileRouteTable(routeBatch));
      routeBatch = [];
    };

    for (const layer of this.#layers) {
      if (layer.segments) {
        routeBatch.push(layer);
        continue;
      }
      flushRoutes();
      const composedHandlers = compose(layer.handlers);
      if (layer.test) {
        const test = layer.test;
        steps.push((ctx, next) => (test(ctx.path) ? composedHandlers(ctx, next) : next()));
      } else {
        steps.push(composedHandlers);
      }
    }
    flushRoutes();

    this.#compiled = compose(steps);
    return this.#compiled;
  }

  /** Run this router's chain against `ctx`, falling through to `next` if nothing terminates it. */
  dispatch(ctx: Context<S>, next: Next): Promise<void> {
    return this.#build()(ctx, next);
  }
}
