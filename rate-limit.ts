// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Fixed-window request throttling. A client can get up to 2x the limit across a window boundary.
// The memory store is per process, so with ANDROMEDA_JOBS > 1 use a shared store.

import type { Context } from "./context.ts";
import { tooManyRequests } from "./errors.ts";
import type { Middleware, State } from "./types.ts";

export interface RateLimitHit {
  /** Requests recorded in the current window, including this one. */
  count: number;
  /** When the current window ends, epoch ms. */
  resetAt: number;
}

export interface RateLimitStore {
  /** Records one request against `key` and returns the running count. */
  hit(key: string, windowMs: number): RateLimitHit | Promise<RateLimitHit>;
}

/** Single-process store, not shared between workers. */
export class MemoryRateLimitStore implements RateLimitStore {
  #windows = new Map<string, RateLimitHit>();

  hit(key: string, windowMs: number): RateLimitHit {
    const now = Date.now();
    const existing = this.#windows.get(key);
    if (existing && existing.resetAt > now) {
      existing.count += 1;
      return existing;
    }
    const fresh = { count: 1, resetAt: now + windowMs };
    this.#windows.set(key, fresh);
    // Sweep expired entries so the map doesn't grow forever
    if (this.#windows.size > 5000) {
      for (const [k, v] of this.#windows) {
        if (v.resetAt <= now) this.#windows.delete(k);
      }
    }
    return fresh;
  }
}

export interface RateLimitRule<S extends object = State> {
  /** Max requests per window for a single client. */
  limit: number;
  windowMs: number;
  /** Distinguishes this rule's counters from other rules'. */
  name: string;
  /** Which requests this rule applies to. */
  match: (ctx: Context<S>) => boolean;
}

export interface RateLimitOptions<S extends object = State> {
  store: RateLimitStore;
  /** Checked in order; the first match wins, so put strict rules first. */
  rules: RateLimitRule<S>[];
  /**
   * Overrides how a client is identified. Defaults to {@link clientIp}.
   * Return the same string for requests that should share a budget.
   */
  key?: (ctx: Context<S>) => string;
}

/**
 * Best-effort client IP: `fly-client-ip`, then `x-forwarded-for` (spoofable without a proxy).
 * Falls back to one shared bucket.
 */
export function clientIp<S extends object>(ctx: Context<S>): string {
  const flyIp = ctx.req.headers.get("fly-client-ip")?.trim();
  if (flyIp) return flyIp;
  const forwarded = ctx.req.headers.get("x-forwarded-for")?.split(",")[0]
    ?.trim();
  if (forwarded) return forwarded;
  return "unknown";
}

/** Throttle requests per client per rule. Requests matching no rule pass through. */
export function rateLimit<S extends object = State>(options: RateLimitOptions<S>): Middleware<S> {
  const identify = options.key ?? clientIp;

  return async (ctx, next) => {
    const rule = options.rules.find((candidate) => candidate.match(ctx));
    if (!rule) return next();

    const key = `${rule.name}:${identify(ctx)}`;
    const hit = await options.store.hit(key, rule.windowMs);
    if (hit.count > rule.limit) {
      const retryAfter = Math.max(
        1,
        Math.ceil((hit.resetAt - Date.now()) / 1000),
      );
      // Set on ctx so the error handler's 429 response picks it up
      ctx.header("Retry-After", String(retryAfter));
      throw tooManyRequests(
        `Too many requests. Try again in ${retryAfter}s.`,
      );
    }
    return next();
  };
}
