// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { signValue, unsignValue } from "./cookies.ts";
import type { CookieOptions } from "./cookies.ts";
import type { Middleware, State } from "./types.ts";

export interface SessionStore {
  get(id: string): Promise<Record<string, unknown> | undefined>;
  set(id: string, data: Record<string, unknown>, maxAgeSeconds: number): Promise<void>;
  destroy(id: string): Promise<void>;
}

export class MemorySessionStore implements SessionStore {
  #entries = new Map<string, { data: Record<string, unknown>; expiresAt: number }>();
  #sweepAfter = 0;

  get(id: string): Promise<Record<string, unknown> | undefined> {
    const entry = this.#entries.get(id);
    if (!entry) return Promise.resolve(undefined);
    if (entry.expiresAt <= Date.now()) {
      this.#entries.delete(id);
      return Promise.resolve(undefined);
    }
    return Promise.resolve({ ...entry.data });
  }

  set(id: string, data: Record<string, unknown>, maxAgeSeconds: number): Promise<void> {
    const now = Date.now();
    if (now >= this.#sweepAfter) {
      for (const [key, entry] of this.#entries) {
        if (entry.expiresAt <= now) this.#entries.delete(key);
      }
      this.#sweepAfter = now + 60_000;
    }
    this.#entries.set(id, { data: { ...data }, expiresAt: now + maxAgeSeconds * 1000 });
    return Promise.resolve();
  }

  destroy(id: string): Promise<void> {
    this.#entries.delete(id);
    return Promise.resolve();
  }
}

export interface Session {
  readonly id: string;
  get(key: string): unknown;
  set(key: string, value: unknown): void;
  delete(key: string): void;
  /** Replace the ID and invalidate the old store entry while preserving data. */
  regenerate(): Promise<void>;
  destroy(): Promise<void>;
}

export interface SessionOptions {
  /** The first key signs new cookies; remaining keys only verify old cookies. */
  secret: string | readonly string[];
  cookieName?: string;
  maxAgeSeconds?: number;
  cookie?: Omit<CookieOptions, "maxAge" | "expires">;
  store?: SessionStore;
}

export function session<S extends object = State>(options: SessionOptions): Middleware<S> {
  const secrets = typeof options.secret === "string" ? [options.secret] : [...options.secret];
  if (!secrets.length || secrets.some((secret) => !secret)) {
    throw new TypeError("Session signing keys must not be empty");
  }
  const store = options.store ?? new MemorySessionStore();
  const cookieName = options.cookieName ?? "sid";
  const maxAgeSeconds = options.maxAgeSeconds ?? 60 * 60 * 24;
  if (!Number.isFinite(maxAgeSeconds) || maxAgeSeconds <= 0) {
    throw new TypeError("Session lifetime must be positive");
  }
  const cookie = { httpOnly: true, path: "/", sameSite: "Lax" as const, ...options.cookie };
  if (cookie.sameSite === "None" && !cookie.secure) {
    throw new TypeError("SameSite=None requires a secure cookie");
  }
  if (cookieName.startsWith("__Host-") && (!cookie.secure || cookie.path !== "/" || cookie.domain)) {
    throw new TypeError("__Host- cookies require Secure, Path=/ and no Domain");
  }

  return async (ctx, next) => {
    const raw = ctx.cookies.get(cookieName);
    let verifiedId: string | null = null;
    let keyIndex = -1;
    if (raw) {
      for (let index = 0; index < secrets.length; index++) {
        verifiedId = await unsignValue(raw, secrets[index]);
        if (verifiedId !== null) { keyIndex = index; break; }
      }
    }
    const existing = verifiedId ? await store.get(verifiedId) : undefined;
    let id = existing && verifiedId ? verifiedId : crypto.randomUUID();
    let needsCookie = !existing || keyIndex !== 0;
    let destroyed = false;
    const data = existing ?? {};
    const sessionObj: Session = {
      get id() { return id; },
      get: (key) => data[key],
      set: (key, value) => { data[key] = value; },
      delete: (key) => { delete data[key]; },
      regenerate: async () => {
        if (destroyed) throw new Error("Cannot regenerate a destroyed session");
        await store.destroy(id);
        id = crypto.randomUUID();
        needsCookie = true;
      },
      destroy: async () => {
        await store.destroy(id);
        destroyed = true;
        ctx.cookies.delete(cookieName, cookie);
      },
    };
    (ctx.state as Record<string, unknown>).session = sessionObj;
    await next();
    if (destroyed) return;
    await store.set(id, data, maxAgeSeconds);
    if (needsCookie) {
      ctx.cookies.set(cookieName, await signValue(id, secrets[0]), { ...cookie, maxAge: maxAgeSeconds });
    }
  };
}
