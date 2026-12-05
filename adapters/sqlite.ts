// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SessionStore } from "../session.ts";
import type { RateLimitHit, RateLimitStore } from "../rate-limit.ts";

export interface SqliteDatabase {
  prepare(sql: string): {
    run(...params: (string | number)[]): unknown;
    get(...params: any[]): unknown;
  };
}

export class SqliteSessionStore implements SessionStore {
  #db: SqliteDatabase;
  #sweepAfter = 0;
  constructor(db: SqliteDatabase) {
    this.#db = db;
    db.prepare(`CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY, data TEXT NOT NULL, expires_at INTEGER NOT NULL
    )`).run();
    db.prepare("CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions (expires_at)").run();
  }

  async get(id: string): Promise<Record<string, unknown> | undefined> {
    const row = this.#db.prepare("SELECT data, expires_at FROM sessions WHERE id = ?").get(id) as
      { data: string; expires_at: number } | undefined;
    if (!row) return undefined;
    if (row.expires_at <= Date.now()) { await this.destroy(id); return undefined; }
    return JSON.parse(row.data);
  }

  async set(id: string, data: Record<string, unknown>, maxAgeSeconds: number): Promise<void> {
    const now = Date.now();
    if (now >= this.#sweepAfter) {
      this.#db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(now);
      this.#sweepAfter = now + 60_000;
    }
    this.#db.prepare(`INSERT INTO sessions (id, data, expires_at) VALUES (?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at`)
      .run(id, JSON.stringify(data), now + maxAgeSeconds * 1000);
  }

  async destroy(id: string): Promise<void> {
    this.#db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
  }
}

export class SqliteRateLimitStore implements RateLimitStore {
  #db: SqliteDatabase;
  #sweepAfter = 0;

  constructor(db: SqliteDatabase) {
    this.#db = db;
    db.prepare(`CREATE TABLE IF NOT EXISTS framework_rate_limits (
      key TEXT NOT NULL, window_ms INTEGER NOT NULL, window_start INTEGER NOT NULL,
      count INTEGER NOT NULL, PRIMARY KEY (key, window_ms, window_start)
    )`).run();
  }

  hit(key: string, windowMs: number): RateLimitHit {
    if (!Number.isSafeInteger(windowMs) || windowMs <= 0) throw new TypeError("Invalid rate limit window");
    const now = Date.now();
    const start = Math.floor(now / windowMs) * windowMs;
    const row = this.#db.prepare(`INSERT INTO framework_rate_limits (key, window_ms, window_start, count)
      VALUES (?, ?, ?, 1) ON CONFLICT(key, window_ms, window_start)
      DO UPDATE SET count = count + 1 RETURNING count`).get(key, windowMs, start) as { count: number };
    if (now >= this.#sweepAfter) {
      this.#db.prepare("DELETE FROM framework_rate_limits WHERE window_start + window_ms <= CAST(? AS INTEGER)").run(now);
      this.#sweepAfter = now + 60_000;
    }
    return { count: row.count, resetAt: start + windowMs };
  }
}
