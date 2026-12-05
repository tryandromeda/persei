// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { badRequest } from "./errors.ts";
import { fields, validate } from "./validation.ts";
import type { Schema } from "./validation.ts";
import { CookieJar } from "./cookies.ts";
import { renderToString } from "./jsx.ts";

/**
 * Per-request context passed to every middleware and handler.
 *
 * Route matching must read `ctx.path`, not `ctx.url.pathname`: it is rewritten inside mounted sub-routers.
 */
export class Context<S extends object = Record<string, unknown>, P extends object = Record<string, string>> {
  req: Request;
  readonly url: URL;
  readonly method: string;
  readonly cookies: CookieJar;

  /** Route params captured by `:name` and `*name` segments. */
  params: P = {} as P;
  /** Free-form bag for passing data between middleware (auth user, session, timers, ...). */
  state: S = {} as S;
  /** Path used for route matching; rewritten while inside a mounted sub-router. */
  path: string;
  /** Set once a handler has produced a response; short-circuits remaining routes. */
  response: Response | null = null;
  pageLayout: ((vnode: unknown) => unknown) | null = null;

  #status = 200;
  #headers = new Headers();

  constructor(req: Request) {
    this.req = req;
    this.url = new URL(req.url);
    this.method = req.method.toUpperCase();
    this.path = this.url.pathname;
    this.cookies = new CookieJar(req.headers.get("cookie"));
  }

  get query(): URLSearchParams {
    return this.url.searchParams;
  }

  async validatedJson<T>(schema: Schema<T>): Promise<T> {
    let value: unknown;
    try { value = await this.req.json(); } catch { throw badRequest("Malformed JSON body"); }
    return validate(schema, value);
  }

  async validatedForm<T>(schema: Schema<T>): Promise<T> {
    let value: FormData;
    try { value = await this.req.formData(); } catch { throw badRequest("Malformed form body"); }
    return validate(schema, fields(value.entries()));
  }

  validatedQuery<T>(schema: Schema<T>): Promise<T> {
    return validate(schema, fields(this.query.entries()));
  }

  /** Set the status used by `json`/`text`/`html` if no `init.status` is given. */
  status(code: number): this {
    this.#status = code;
    return this;
  }

  /** Set a header used by `json`/`text`/`html` (merged under any `init.headers`). */
  header(name: string, value: string): this {
    this.#headers.set(name, value);
    return this;
  }

  json(data: unknown, init?: ResponseInit): Response {
    return this.#build(JSON.stringify(data), "application/json; charset=utf-8", init);
  }

  text(body: string, init?: ResponseInit): Response {
    return this.#build(body, "text/plain; charset=utf-8", init);
  }

  html(body: string, init?: ResponseInit): Response {
    return this.#build(body, "text/html; charset=utf-8", init);
  }

  /** Render a vnode tree to an HTML response. */
  jsx(vnode: unknown, init?: ResponseInit): Response {
    return this.html(renderToString(this.pageLayout ? this.pageLayout(vnode) : vnode), init);
  }

  /** A bodyless response (204 by default). A 204/205/304 with any body, even "", throws. */
  noContent(status = 204): Response {
    const res = new Response(null, { status, headers: this.#headers });
    this.response = res;
    return res;
  }

  redirect(location: string, status = 302): Response {
    const res = new Response(null, { status, headers: new Headers([...this.#headers, ["location", location]]) });
    this.response = res;
    return res;
  }

  #build(body: string, defaultContentType: string, init?: ResponseInit): Response {
    const headers = new Headers(this.#headers);
    if (init?.headers) new Headers(init.headers).forEach((v, k) => headers.set(k, v));
    if (!headers.has("content-type")) headers.set("content-type", defaultContentType);
    const res = new Response(body, {
      status: init?.status ?? this.#status,
      statusText: init?.statusText,
      headers,
    });
    this.response = res;
    return res;
  }
}
