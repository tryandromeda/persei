// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { readDirSync } from "andromeda:fs";
import { cwd } from "andromeda:process";
import { isHttpError } from "./errors.ts";
import { h } from "./jsx.ts";
import { Router } from "./router.ts";
import type { Context } from "./context.ts";
import type { HttpMethod, Middleware, State } from "./types.ts";

const METHODS: HttpMethod[] = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];
const SUPPORT = new Set(["_layout", "_middleware", "_error", "_404"]);

type Component<S extends object> = (props: {
  params: Record<string, string>;
  state: S;
  url: URL;
  children?: unknown;
  error?: unknown;
  status?: number;
}) => unknown;

interface RouteModule<S extends object> {
  handler?: Partial<Record<HttpMethod, Middleware<S>>> | Middleware<S> | Middleware<S>[];
  default?: Component<S>;
}

interface RouteFile<S extends object> {
  path: string;
  directory: string;
  segments: string[];
  stem: string;
  module?: RouteModule<S>;
}

function walk<S extends object>(directory: string, segments: string[], out: RouteFile<S>[]): void {
  for (const entry of readDirSync(directory)) {
    if (entry.name.startsWith(".")) continue;
    const path = `${directory}/${entry.name}`;
    if (entry.isDirectory) {
      if (!entry.name.startsWith("_")) walk(path, [...segments, entry.name], out);
    } else if (entry.isFile && !entry.name.endsWith(".d.ts")) {
      const match = /^(.+)\.(tsx?|jsx?)$/.exec(entry.name);
      if (!match || (match[1].startsWith("_") && !SUPPORT.has(match[1]))) continue;
      out.push({ path, directory: segments.join("/"), segments, stem: match[1] });
    }
  }
}

function pattern(segments: string[]): string {
  const mapped = segments.map((segment, index) => {
    const rest = /^\[\.\.\.(.+)\]$/.exec(segment);
    if (rest) {
      if (index !== segments.length - 1) throw new Error("Catch-all parameters must be last");
      return `*${rest[1]}`;
    }
    const param = /^\[(.+)\]$/.exec(segment);
    return param ? `:${param[1]}` : segment;
  });
  return `/${mapped.join("/")}`;
}

function specificity(a: string, b: string): number {
  const left = a.split("/").filter(Boolean);
  const right = b.split("/").filter(Boolean);
  const rank = (segment: string | undefined) => segment === undefined ? 4
    : segment.startsWith("*") ? 1 : segment.startsWith(":") ? 2 : 3;
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const diff = rank(right[index]) - rank(left[index]);
    if (diff) return diff;
  }
  return a.localeCompare(b);
}

function ancestors(directory: string): string[] {
  const parts = directory.split("/").filter(Boolean);
  return ["", ...parts.map((_, index) => parts.slice(0, index + 1).join("/"))];
}

export interface FileRoutesOptions {
  routesDir: string;
}

export async function fileRoutes<S extends object = State>(app: Router<S>, options: FileRoutesOptions): Promise<void> {
  const directory = options.routesDir.startsWith("/") ? options.routesDir : `${cwd()}/${options.routesDir}`;
  const files: RouteFile<S>[] = [];
  walk(directory.replace(/\/+$/, ""), [], files);
  files.sort((a, b) => a.path.localeCompare(b.path));
  const support = new Map<string, RouteModule<S>>();
  for (const file of files) {
    try { file.module = await import(`file://${file.path.split("/").map(encodeURIComponent).join("/")}`) as RouteModule<S>; }
    catch (cause) { throw new Error(`Failed to import route ${file.path}`, { cause }); }
    if (SUPPORT.has(file.stem)) {
      const key = `${file.directory}/${file.stem}`;
      if (support.has(key)) throw new Error(`Duplicate route support file ${key}`);
      if (file.stem !== "_middleware" && typeof file.module.default !== "function") {
        throw new Error(`Expected a default component in ${file.path}`);
      }
      support.set(key, file.module);
    }
  }

  const staged = new Router<S>();
  const registered = new Set<string>();
  const componentProps = (ctx: Context<S>) => ({ params: ctx.params, state: ctx.state, url: ctx.url });
  const wrap = (ctx: Context<S>, dirs: string[], node: unknown) => {
    let vnode = node;
    for (const dir of [...dirs].reverse()) {
      const Layout = support.get(`${dir}/_layout`)?.default;
      if (Layout) vnode = h(Layout, { ...componentProps(ctx), children: vnode });
    }
    return vnode;
  };
  const render = (ctx: Context<S>, Component: Component<S>, dirs: string[], extra = {}) =>
    ctx.jsx(wrap(ctx, dirs, h(Component, { ...componentProps(ctx), ...extra })));
  const chain = (dirs: string[]): Middleware<S>[] => {
    const catchErrors: Middleware<S> = async (ctx, next) => {
      try { await next(); }
      catch (error) {
        ctx.response = null;
        let failure = error;
        for (let index = dirs.length - 1; index >= 0; index--) {
          const ErrorPage = support.get(`${dirs[index]}/_error`)?.default;
          if (!ErrorPage) continue;
          const status = isHttpError(failure) ? failure.status : 500;
          try {
            ctx.status(status);
            return render(ctx, ErrorPage, dirs.slice(0, index + 1), { error: failure, status });
          } catch (nested) { failure = nested; ctx.response = null; }
        }
        throw failure;
      }
    };
    const withLayouts: Middleware<S> = async (ctx, next) => {
      const previous = ctx.pageLayout;
      ctx.pageLayout = (node) => wrap(ctx, dirs, node);
      try { await next(); } finally { ctx.pageLayout = previous; }
    };
    const middleware: Middleware<S>[] = [catchErrors, withLayouts];
    for (const dir of dirs) {
      const mod = support.get(`${dir}/_middleware`);
      if (!mod) continue;
      const handlers = mod.handler ?? mod.default;
      const list = Array.isArray(handlers) ? handlers : [handlers];
      if (!list.every((handler) => typeof handler === "function")) {
        throw new Error(`Invalid middleware in ${dir || "/"}`);
      }
      middleware.push(...list as Middleware<S>[]);
    }
    return middleware;
  };
  const routes = files.filter((file) => !SUPPORT.has(file.stem)).map((file) => ({
    file,
    path: pattern(file.stem === "index" ? file.segments : [...file.segments, file.stem]),
  })).sort((a, b) => specificity(a.path, b.path));

  for (const { file, path } of routes) {
    const mod = file.module!;
    if (mod.handler && (typeof mod.handler !== "object" || Array.isArray(mod.handler))) {
      throw new Error(`Expected method handlers in ${file.path}`);
    }
    const handlers = mod.handler as Partial<Record<HttpMethod, Middleware<S>>> | undefined;
    const dirs = ancestors(file.directory);
    for (const method of METHODS) {
      let handler = handlers?.[method];
      if (handler !== undefined && typeof handler !== "function") throw new Error(`Invalid ${method} handler in ${file.path}`);
      if (!handler && method === "GET" && mod.default) {
        const Component = mod.default;
        handler = (ctx) => ctx.jsx(h(Component, componentProps(ctx)));
      }
      if (!handler) continue;
      const key = `${method} ${path.replace(/:[^/]+/g, ":").replace(/\*[^/]+/g, "*")}`;
      if (registered.has(key)) throw new Error(`Duplicate route ${key}`);
      registered.add(key);
      staged.route(method, path, ...chain(dirs), handler);
    }
  }
  const notFound = files.filter((file) => file.stem === "_404").sort((a, b) => specificity(`${pattern(a.segments)}/*rest`, `${pattern(b.segments)}/*rest`));
  for (const file of notFound) {
    const dirs = ancestors(file.directory);
    const prefix = pattern(file.segments);
    const handler: Middleware<S> = (ctx) => {
      ctx.status(404);
      return ctx.jsx(h(file.module!.default!, { ...componentProps(ctx), status: 404 }));
    };
    staged.all(prefix, ...chain(dirs), handler);
    staged.all(`${prefix === "/" ? "" : prefix}/*rest`, ...chain(dirs), handler);
  }
  app.use((ctx, next) => staged.dispatch(ctx, next));
}
