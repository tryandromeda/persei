// SQLite schema and data access for Andromeda Cantina.

import { Database, type DatabaseSync } from "andromeda:sqlite";
import { decryptSecret, encryptSecret } from "./crypto.ts";
import { normalizeTags, parseTags, SNIPPET_TEMPLATES, type SnippetConfig } from "./helpers.ts";

export type { DatabaseSync };
export { SqliteRateLimitStore, SqliteSessionStore } from "persei/adapters/sqlite.ts";

export type SnippetKind = "script" | "http";
export type SnippetVisibility = "public" | "private";
export type RunTrigger = "manual" | "http";
export type RunStatus = "ok" | "error" | "timeout";

export interface User {
  id: number;
  username: string;
  password_hash: string;
  github_id: string | null;
  display_name: string;
  bio: string;
  created_at: string;
}

export interface SnippetRow {
  id: number;
  owner_id: number;
  slug: string;
  title: string;
  description: string;
  kind: SnippetKind;
  visibility: SnippetVisibility;
  tags: string;
  code: string;
  config_json: string;
  forked_from_id: number | null;
  run_count: number;
  created_at: string;
  updated_at: string;
}

export interface SnippetView extends SnippetRow {
  owner_username: string;
  owner_display_name: string;
  star_count: number;
  fork_count: number;
  viewer_starred: number;
  forked_from_username: string | null;
  forked_from_slug: string | null;
}

export interface SnippetRevision {
  id: number;
  snippet_id: number;
  version: number;
  code: string;
  created_at: string;
}

export interface SnippetRun {
  id: number;
  snippet_id: number;
  trigger: RunTrigger;
  status: RunStatus;
  exit_code: number | null;
  http_method: string | null;
  http_path: string | null;
  http_status: number | null;
  duration_ms: number;
  stdout: string;
  stderr: string;
  created_at: string;
}

export interface UserEnvVar {
  id: number;
  user_id: number;
  key: string;
  value: string;
  updated_at: string;
}

export interface UserToken {
  id: number;
  user_id: number;
  name: string;
  token_prefix: string;
  last_used_at: string | null;
  created_at: string;
}

export function openDb(path: string): DatabaseSync {
  const db = new Database(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;

    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      github_id TEXT UNIQUE,
      display_name TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS snippets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      slug TEXT NOT NULL COLLATE NOCASE,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL CHECK (kind IN ('script', 'http')),
      visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'private')),
      tags TEXT NOT NULL DEFAULT '',
      code TEXT NOT NULL,
      config_json TEXT NOT NULL DEFAULT '{}',
      forked_from_id INTEGER REFERENCES snippets(id) ON DELETE SET NULL,
      run_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(owner_id, slug)
    );

    CREATE INDEX IF NOT EXISTS idx_snippets_owner ON snippets(owner_id);
    CREATE INDEX IF NOT EXISTS idx_snippets_visibility_updated ON snippets(visibility, updated_at DESC);

    CREATE TABLE IF NOT EXISTS snippet_revisions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snippet_id INTEGER NOT NULL REFERENCES snippets(id) ON DELETE CASCADE,
      version INTEGER NOT NULL,
      code TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(snippet_id, version)
    );

    CREATE TABLE IF NOT EXISTS snippet_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      snippet_id INTEGER NOT NULL REFERENCES snippets(id) ON DELETE CASCADE,
      trigger TEXT NOT NULL CHECK (trigger IN ('manual', 'http')),
      status TEXT NOT NULL CHECK (status IN ('ok', 'error', 'timeout')),
      exit_code INTEGER,
      http_method TEXT,
      http_path TEXT,
      http_status INTEGER,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      stdout TEXT NOT NULL DEFAULT '',
      stderr TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_snippet_runs_snippet ON snippet_runs(snippet_id, id DESC);

    CREATE TABLE IF NOT EXISTS snippet_stars (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      snippet_id INTEGER NOT NULL REFERENCES snippets(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, snippet_id)
    );

    CREATE TABLE IF NOT EXISTS user_env_vars (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(user_id, key)
    );

    CREATE TABLE IF NOT EXISTS user_tokens (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      token_prefix TEXT NOT NULL,
      last_used_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  // Migrate older databases that predate config_json or tags.
  const cols = db.prepare("PRAGMA table_info(snippets)").all() as { name: string }[];
  if (!cols.some((c) => c.name === "config_json")) {
    db.exec("ALTER TABLE snippets ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}'");
  }
  if (!cols.some((c) => c.name === "tags")) {
    db.exec("ALTER TABLE snippets ADD COLUMN tags TEXT NOT NULL DEFAULT ''");
  }

  seedDemoData(db);
  return db;
}

function seedDemoData(db: DatabaseSync): void {
  const existing = db.prepare("SELECT COUNT(*) as count FROM users").get() as { count: number };
  if (existing.count > 0) return;

  const insertUser = db.prepare(
    "INSERT INTO users (username, password_hash, display_name, bio) VALUES (?, ?, ?, ?)",
  );
  const res = insertUser.run(
    "andromeda",
    "disabled-seed-account",
    "Andromeda",
    "Official starter scripts and HTTP endpoints for Andromeda Cantina.",
  );
  const ownerId = Number(res.lastInsertRowid);

  for (const tpl of SNIPPET_TEMPLATES) {
    createSnippet(db, {
      ownerId,
      slug: tpl.slug,
      title: tpl.title,
      description: tpl.description,
      kind: tpl.kind,
      visibility: "public",
      tags: tpl.tags,
      code: tpl.code,
      config: tpl.config,
    });
  }
}

export function findUserById(db: DatabaseSync, id: number): User | undefined {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id) as User | undefined;
}

export function findUserByUsername(db: DatabaseSync, username: string): User | undefined {
  return db.prepare("SELECT * FROM users WHERE username = ? COLLATE NOCASE").get(username) as User | undefined;
}

export function createUser(
  db: DatabaseSync,
  username: string,
  passwordHash: string,
  displayName = "",
): User {
  const res = db
    .prepare("INSERT INTO users (username, password_hash, display_name) VALUES (?, ?, ?)")
    .run(username, passwordHash, displayName || username);
  return findUserById(db, Number(res.lastInsertRowid))!;
}

export function findOrCreateGithubUser(
  db: DatabaseSync,
  profile: { id: string; username?: string; name?: string },
): User {
  const byGithub = db
    .prepare("SELECT * FROM users WHERE github_id = ?")
    .get(profile.id) as User | undefined;
  if (byGithub) return byGithub;

  const base = (profile.username ?? `user_${profile.id}`)
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 24) || `user_${profile.id}`;

  let candidate = base;
  let suffix = 1;
  while (findUserByUsername(db, candidate)) {
    candidate = `${base}_${suffix++}`;
  }

  const res = db
    .prepare("INSERT INTO users (username, password_hash, github_id, display_name) VALUES (?, ?, ?, ?)")
    .run(candidate, "oauth-only", profile.id, profile.name || candidate);
  return findUserById(db, Number(res.lastInsertRowid))!;
}

const SNIPPET_VIEW_SELECT = `
  SELECT
    s.*,
    u.username AS owner_username,
    u.display_name AS owner_display_name,
    (SELECT COUNT(*) FROM snippet_stars st WHERE st.snippet_id = s.id) AS star_count,
    (SELECT COUNT(*) FROM snippets fk WHERE fk.forked_from_id = s.id) AS fork_count,
    CASE WHEN EXISTS(
      SELECT 1 FROM snippet_stars st WHERE st.snippet_id = s.id AND st.user_id = ?
    ) THEN 1 ELSE 0 END AS viewer_starred,
    fu.username AS forked_from_username,
    fs.slug AS forked_from_slug
  FROM snippets s
  JOIN users u ON u.id = s.owner_id
  LEFT JOIN snippets fs ON fs.id = s.forked_from_id
  LEFT JOIN users fu ON fu.id = fs.owner_id
`;

export function createSnippet(
  db: DatabaseSync,
  input: {
    ownerId: number;
    slug: string;
    title: string;
    description: string;
    kind: SnippetKind;
    visibility: SnippetVisibility;
    tags?: string;
    code: string;
    config?: SnippetConfig;
    forkedFromId?: number | null;
  },
): SnippetRow {
  const configJson = JSON.stringify(input.config ?? {});
  const tags = normalizeTags(input.tags ?? "");
  const res = db
    .prepare(
      `INSERT INTO snippets (owner_id, slug, title, description, kind, visibility, tags, code, config_json, forked_from_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.ownerId,
      input.slug,
      input.title,
      input.description,
      input.kind,
      input.visibility,
      tags,
      input.code,
      configJson,
      input.forkedFromId ?? null,
    );
  const snippetId = Number(res.lastInsertRowid);
  db.prepare("INSERT INTO snippet_revisions (snippet_id, version, code) VALUES (?, 1, ?)")
    .run(snippetId, input.code);
  return db.prepare("SELECT * FROM snippets WHERE id = ?").get(snippetId) as SnippetRow;
}

export function getSnippetById(
  db: DatabaseSync,
  id: number,
  viewerId = 0,
): SnippetView | undefined {
  return db
    .prepare(`${SNIPPET_VIEW_SELECT} WHERE s.id = ?`)
    .get(viewerId, id) as SnippetView | undefined;
}

export function getSnippetByOwnerAndSlug(
  db: DatabaseSync,
  username: string,
  slug: string,
  viewerId = 0,
): SnippetView | undefined {
  return db
    .prepare(`${SNIPPET_VIEW_SELECT} WHERE u.username = ? COLLATE NOCASE AND s.slug = ? COLLATE NOCASE`)
    .get(viewerId, username, slug) as SnippetView | undefined;
}

export function updateSnippet(
  db: DatabaseSync,
  id: number,
  patch: {
    title?: string;
    slug?: string;
    description?: string;
    kind?: SnippetKind;
    visibility?: SnippetVisibility;
    tags?: string;
    code?: string;
    config?: SnippetConfig;
  },
): SnippetRow | undefined {
  const current = db.prepare("SELECT * FROM snippets WHERE id = ?").get(id) as SnippetRow | undefined;
  if (!current) return undefined;

  const nextTitle = patch.title ?? current.title;
  const nextSlug = patch.slug ?? current.slug;
  const nextDescription = patch.description ?? current.description;
  const nextKind = patch.kind ?? current.kind;
  const nextVisibility = patch.visibility ?? current.visibility;
  const nextTags = patch.tags !== undefined ? normalizeTags(patch.tags) : current.tags;
  const nextCode = patch.code ?? current.code;
  const nextConfigJson = patch.config !== undefined ? JSON.stringify(patch.config) : current.config_json;

  db.prepare(
    `UPDATE snippets
     SET title = ?, slug = ?, description = ?, kind = ?, visibility = ?, tags = ?, code = ?, config_json = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(nextTitle, nextSlug, nextDescription, nextKind, nextVisibility, nextTags, nextCode, nextConfigJson, id);

  if (nextCode !== current.code) {
    const row = db
      .prepare("SELECT COALESCE(MAX(version), 0) AS max_ver FROM snippet_revisions WHERE snippet_id = ?")
      .get(id) as { max_ver: number };
    db.prepare("INSERT INTO snippet_revisions (snippet_id, version, code) VALUES (?, ?, ?)")
      .run(id, row.max_ver + 1, nextCode);
  }

  return db.prepare("SELECT * FROM snippets WHERE id = ?").get(id) as SnippetRow;
}

export function deleteSnippet(db: DatabaseSync, id: number): void {
  db.prepare("DELETE FROM snippets WHERE id = ?").run(id);
}

export function listPublicSnippets(
  db: DatabaseSync,
  opts: {
    viewerId?: number;
    query?: string;
    tag?: string;
    kind?: SnippetKind | "all";
    sort?: "recent" | "stars" | "runs";
    limit?: number;
  } = {},
): SnippetView[] {
  const viewerId = opts.viewerId ?? 0;
  const clauses: string[] = ["s.visibility = 'public'"];
  const params: (string | number)[] = [viewerId];

  if (opts.kind && opts.kind !== "all") {
    clauses.push("s.kind = ?");
    params.push(opts.kind);
  }

  if (opts.tag && opts.tag.trim()) {
    const cleanTag = opts.tag.trim().toLowerCase().replace(/[^a-z0-9-]/g, "");
    if (cleanTag) {
      clauses.push("(',' || s.tags || ',') LIKE ?");
      params.push(`%,${cleanTag},%`);
    }
  }

  if (opts.query && opts.query.trim()) {
    const like = `%${opts.query.trim()}%`;
    clauses.push("(s.title LIKE ? OR s.slug LIKE ? OR s.description LIKE ? OR s.tags LIKE ? OR u.username LIKE ?)");
    params.push(like, like, like, like, like);
  }

  const orderBy =
    opts.sort === "stars"
      ? "star_count DESC, s.updated_at DESC"
      : opts.sort === "runs"
      ? "s.run_count DESC, s.updated_at DESC"
      : "s.updated_at DESC";

  const limit = Math.min(Math.max(opts.limit ?? 40, 1), 100);
  params.push(limit);

  return db
    .prepare(`${SNIPPET_VIEW_SELECT} WHERE ${clauses.join(" AND ")} ORDER BY ${orderBy} LIMIT ?`)
    .all(...params) as SnippetView[];
}

export function listUserSnippets(
  db: DatabaseSync,
  ownerId: number,
  viewerId: number,
): SnippetView[] {
  const includePrivate = ownerId === viewerId;
  const visibilityClause = includePrivate ? "" : "AND s.visibility = 'public'";
  return db
    .prepare(
      `${SNIPPET_VIEW_SELECT} WHERE s.owner_id = ? ${visibilityClause} ORDER BY s.updated_at DESC`,
    )
    .all(viewerId, ownerId) as SnippetView[];
}

export function findAvailableSlug(db: DatabaseSync, ownerId: number, baseSlug: string): string {
  const clean = baseSlug || "snippet";
  let candidate = clean;
  let counter = 2;
  while (
    db
      .prepare("SELECT 1 FROM snippets WHERE owner_id = ? AND slug = ? COLLATE NOCASE")
      .get(ownerId, candidate)
  ) {
    candidate = `${clean}-${counter++}`;
  }
  return candidate;
}

export function listPopularTags(db: DatabaseSync, limit = 14): { tag: string; count: number }[] {
  const rows = db
    .prepare("SELECT tags FROM snippets WHERE visibility = 'public' AND tags != ''")
    .all() as { tags: string }[];
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const tag of parseTags(row.tags)) {
      counts.set(tag, (counts.get(tag) ?? 0) + 1);
    }
  }
  return Array.from(counts.entries())
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .slice(0, limit);
}

export function forkSnippet(
  db: DatabaseSync,
  source: SnippetView,
  newOwnerId: number,
): SnippetRow {
  const slug = findAvailableSlug(db, newOwnerId, source.slug);
  let parsedConfig: SnippetConfig = {};
  try {
    parsedConfig = JSON.parse(source.config_json || "{}") as SnippetConfig;
  } catch {
    parsedConfig = {};
  }
  return createSnippet(db, {
    ownerId: newOwnerId,
    slug,
    title: source.title,
    description: source.description,
    kind: source.kind,
    visibility: "public",
    tags: source.tags,
    code: source.code,
    config: parsedConfig,
    forkedFromId: source.id,
  });
}

export function setSnippetStar(
  db: DatabaseSync,
  userId: number,
  snippetId: number,
  starred: boolean,
): { starred: boolean; count: number } {
  if (starred) {
    db.prepare("INSERT OR IGNORE INTO snippet_stars (user_id, snippet_id) VALUES (?, ?)")
      .run(userId, snippetId);
  } else {
    db.prepare("DELETE FROM snippet_stars WHERE user_id = ? AND snippet_id = ?")
      .run(userId, snippetId);
  }
  const row = db
    .prepare("SELECT COUNT(*) AS count FROM snippet_stars WHERE snippet_id = ?")
    .get(snippetId) as { count: number };
  return { starred, count: row.count };
}

export function listRevisions(db: DatabaseSync, snippetId: number, limit = 25): SnippetRevision[] {
  return db
    .prepare("SELECT * FROM snippet_revisions WHERE snippet_id = ? ORDER BY version DESC LIMIT ?")
    .all(snippetId, limit) as SnippetRevision[];
}

export function getRevision(
  db: DatabaseSync,
  snippetId: number,
  version: number,
): SnippetRevision | undefined {
  return db
    .prepare("SELECT * FROM snippet_revisions WHERE snippet_id = ? AND version = ?")
    .get(snippetId, version) as SnippetRevision | undefined;
}

export function recordRun(
  db: DatabaseSync,
  input: {
    snippetId: number;
    trigger: RunTrigger;
    status: RunStatus;
    exitCode: number | null;
    httpMethod?: string | null;
    httpPath?: string | null;
    httpStatus?: number | null;
    durationMs: number;
    stdout: string;
    stderr: string;
  },
): SnippetRun {
  const res = db
    .prepare(
      `INSERT INTO snippet_runs
        (snippet_id, trigger, status, exit_code, http_method, http_path, http_status, duration_ms, stdout, stderr)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.snippetId,
      input.trigger,
      input.status,
      input.exitCode,
      input.httpMethod ?? null,
      input.httpPath ?? null,
      input.httpStatus ?? null,
      input.durationMs,
      input.stdout,
      input.stderr,
    );

  db.prepare("UPDATE snippets SET run_count = run_count + 1 WHERE id = ?").run(input.snippetId);

  // Keep the most recent 50 runs per snippet so the table stays bounded.
  db.prepare(
    `DELETE FROM snippet_runs
     WHERE snippet_id = ?
       AND id NOT IN (
         SELECT id FROM snippet_runs WHERE snippet_id = ? ORDER BY id DESC LIMIT 50
       )`,
  ).run(input.snippetId, input.snippetId);

  return db
    .prepare("SELECT * FROM snippet_runs WHERE id = ?")
    .get(Number(res.lastInsertRowid)) as SnippetRun;
}

export function listRuns(db: DatabaseSync, snippetId: number, limit = 20): SnippetRun[] {
  return db
    .prepare("SELECT * FROM snippet_runs WHERE snippet_id = ? ORDER BY id DESC LIMIT ?")
    .all(snippetId, limit) as SnippetRun[];
}

export function listUserEnvVars(db: DatabaseSync, userId: number): UserEnvVar[] {
  return db
    .prepare("SELECT * FROM user_env_vars WHERE user_id = ? ORDER BY key ASC")
    .all(userId) as UserEnvVar[];
}

export async function getUserEnvMap(
  db: DatabaseSync,
  userId: number,
  encryptionKey: string,
): Promise<Record<string, string>> {
  const rows = listUserEnvVars(db, userId);
  const out: Record<string, string> = {};
  for (const row of rows) {
    out[row.key] = await decryptSecret(row.value, encryptionKey);
  }
  return out;
}

export async function upsertUserEnvVar(
  db: DatabaseSync,
  userId: number,
  key: string,
  value: string,
  encryptionKey: string,
): Promise<void> {
  const encrypted = await encryptSecret(value, encryptionKey);
  db.prepare(
    `INSERT INTO user_env_vars (user_id, key, value, updated_at)
     VALUES (?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')`,
  ).run(userId, key, encrypted);
}

export function deleteUserEnvVar(db: DatabaseSync, userId: number, key: string): void {
  db.prepare("DELETE FROM user_env_vars WHERE user_id = ? AND key = ?").run(userId, key);
}

export function listUserTokens(db: DatabaseSync, userId: number): UserToken[] {
  return db
    .prepare(
      "SELECT id, user_id, name, token_prefix, last_used_at, created_at FROM user_tokens WHERE user_id = ? ORDER BY id DESC",
    )
    .all(userId) as UserToken[];
}

export function createUserToken(
  db: DatabaseSync,
  userId: number,
  name: string,
  tokenHash: string,
  tokenPrefix: string,
): UserToken {
  const res = db
    .prepare("INSERT INTO user_tokens (user_id, name, token_hash, token_prefix) VALUES (?, ?, ?, ?)")
    .run(userId, name, tokenHash, tokenPrefix);
  return db
    .prepare("SELECT id, user_id, name, token_prefix, last_used_at, created_at FROM user_tokens WHERE id = ?")
    .get(Number(res.lastInsertRowid)) as UserToken;
}

export function deleteUserToken(db: DatabaseSync, userId: number, tokenId: number): void {
  db.prepare("DELETE FROM user_tokens WHERE id = ? AND user_id = ?").run(tokenId, userId);
}

export function findUserIdByTokenHash(db: DatabaseSync, tokenHash: string): number | null {
  const row = db
    .prepare("SELECT id, user_id FROM user_tokens WHERE token_hash = ?")
    .get(tokenHash) as { id: number; user_id: number } | undefined;
  if (!row) return null;
  db.prepare("UPDATE user_tokens SET last_used_at = datetime('now') WHERE id = ?").run(row.id);
  return row.user_id;
}
