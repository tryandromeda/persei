// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { serve, type ServeOptions } from "andromeda:http";
import { Context } from "./context.ts";
import { isHttpError } from "./errors.ts";
import type { State } from "./types.ts";
import type { ValidationError } from "./validation.ts";
import { Router } from "./router.ts";

export type ErrorHandler<S extends object = State> = (err: unknown, ctx: Context<S>) => Response | Promise<Response>;

/** A `Router` that builds the `Context`, handles errors and cookies, and serves via `andromeda:http`. */
export class App<S extends object = State> extends Router<S> {
  #onError: ErrorHandler<S> | null = null;

  /** Install a custom handler for errors thrown by middleware/routes. Otherwise a generic 500 is sent. */
  onError(handler: ErrorHandler<S>): this {
    this.#onError = handler;
    return this;
  }

  /** Handle one request end-to-end. This is what you hand to `serve`. */
  async fetch(request: Request): Promise<Response> {
    const ctx = new Context<S>(request);
    try {
      await this.dispatch(ctx, async () => {});
    } catch (err) {
      ctx.response = await this.#handleError(err, ctx);
    }

    const response = ctx.response ?? new Response("Not Found", { status: 404 });
    for (const cookie of ctx.cookies.pending) response.headers.append("Set-Cookie", cookie);
    return response;
  }

  async #handleError(err: unknown, ctx: Context<S>): Promise<Response> {
    if (this.#onError) {
      try {
        return await this.#onError(err, ctx);
      } catch (handlerErr) {
        console.error("error handler itself threw:", handlerErr);
      }
    }
    if (isHttpError(err)) {
      if (!err.expose) console.error(err);
      const validation = err as Partial<ValidationError>;
      return ctx.status(err.status).json({
        error: err.expose ? err.message : "Internal Server Error",
        ...(validation.isValidationError ? { issues: validation.issues } : {}),
      });
    }
    console.error(err);
    return ctx.status(500).json({ error: "Internal Server Error" });
  }

  /** Start serving. Options are forwarded to `serve` verbatim. */
  listen(options?: ServeOptions): Promise<void> {
    return serve((req) => this.fetch(req), options);
  }
}
