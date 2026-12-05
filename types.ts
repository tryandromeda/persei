// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "./context.ts";

/** Advances to the next middleware/route in the chain. */
export type Next = () => Promise<void>;

export type State = Record<string, unknown>;

export type RouteParams<Path extends string> = string extends Path
  ? Record<string, string>
  : Path extends `${infer Head}/${infer Tail}` ? RouteParams<Head> & RouteParams<Tail>
  : Path extends `:${infer Name}` ? Record<Name, string>
  : Path extends `*${infer Name}` ? Record<Name extends "" ? "wildcard" : Name, string>
  : {};

/** A request handler that can wrap the rest of the middleware chain. */
export type Middleware<S extends object = State, P extends object = Record<string, string>> = (
  ctx: Context<S, P>,
  next: Next,
) => Response | void | Promise<Response | void>;

export type HttpMethod =
  | "GET"
  | "POST"
  | "PUT"
  | "PATCH"
  | "DELETE"
  | "HEAD"
  | "OPTIONS";
