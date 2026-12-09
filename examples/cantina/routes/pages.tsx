// HTML page routes for Andromeda Cantina.

import type { App } from "persei";
import { renderMarkdown } from "persei";
import {
  Clock,
  GitFork,
  Globe,
  KeyRound,
  Lock,
  Play,
  Plus,
  Search,
  Star,
  Terminal,
  Trash2,
} from "lucide-preact";
import type { CantinaState } from "../context.ts";
import {
  createSnippet,
  findAvailableSlug,
  findUserByUsername,
  getSnippetByOwnerAndSlug,
  listPopularTags,
  listPublicSnippets,
  listRevisions,
  listRuns,
  listUserEnvVars,
  listUserSnippets,
  listUserTokens,
  type SnippetView,
} from "../db.ts";
import {
  endpointPath,
  formatRelativeTime,
  isSnippetKind,
  isSnippetVisibility,
  normalizeSlug,
  normalizeTags,
  normalizeUsername,
  parseSnippetConfig,
  parseTags,
  profilePath,
  rawSnippetPath,
  SLUG_RE,
  SNIPPET_TEMPLATES,
  snippetPath,
} from "../helpers.ts";
import { renderPage } from "../layout.tsx";
import { avatarHtml } from "../avatar.ts";
import { highlightTs } from "../highlight.ts";
import { lintSnippet } from "../lint.ts";

function SnippetCard({
  snippet,
  StarButton,
}: {
  snippet: SnippetView;
  StarButton: (props: Record<string, unknown>) => unknown;
}) {
  const href = snippetPath(snippet.owner_username, snippet.slug);
  const preview = snippet.code
    .split("\n")
    .slice(0, 6)
    .join("\n");

  return (
    <article class="snippet-card">
      <div class="card-top">
        <div class="card-title-group">
          <div class="card-meta-row">
            <span class={snippet.kind === "http" ? "badge badge-http" : "badge badge-script"}>
              {snippet.kind === "http" ? <Globe size={11} /> : <Terminal size={11} />}
              {snippet.kind === "http" ? "HTTP" : "Script"}
            </span>
            {snippet.visibility === "private" ? (
              <span class="badge badge-private">
                <Lock size={11} /> Private
              </span>
            ) : null}
            <a class="author-link" href={profilePath(snippet.owner_username)}>
              <span
                class="avatar avatar-xs"
                dangerouslySetInnerHTML={{ __html: avatarHtml(snippet.owner_username, 18) }}
              />
              <span>@{snippet.owner_username}</span>
            </a>
          </div>
          <h3>
            <a href={href}>{snippet.title}</a>
          </h3>
        </div>
        <StarButton
          snippetId={snippet.id}
          initialStarred={Boolean(snippet.viewer_starred)}
          initialCount={snippet.star_count}
        />
      </div>
      {snippet.description ? (
        <p class="card-desc">{snippet.description}</p>
      ) : null}
      {parseTags(snippet.tags).length > 0 ? (
        <div class="card-tags">
          {parseTags(snippet.tags).map((tag) => (
            <a key={tag} class="tag-pill" href={`/?tag=${encodeURIComponent(tag)}`}>
              #{tag}
            </a>
          ))}
        </div>
      ) : null}
      <a class="card-code-link" href={href} tabIndex={-1}>
        <pre class="card-code"><code dangerouslySetInnerHTML={{ __html: highlightTs(preview) }} /></pre>
      </a>
      <div class="card-footer">
        <span class="stat">
          <Play size={12} /> {snippet.run_count} {snippet.run_count === 1 ? "run" : "runs"}
        </span>
        <span class="stat">
          <GitFork size={12} /> {snippet.fork_count}
        </span>
        <span class="stat">
          <Clock size={12} /> {formatRelativeTime(snippet.updated_at)}
        </span>
        <a class="card-open" href={href}>Open</a>
      </div>
    </article>
  );
}

export function registerPageRoutes(app: App<CantinaState>): void {
  // Home and Explore feed.
  app.get("/", (ctx) => {
    const query = (ctx.query.get("q") ?? "").trim();
    const activeTag = (ctx.query.get("tag") ?? "").trim().toLowerCase();
    const rawKind = ctx.query.get("kind") ?? "all";
    const kind = rawKind === "script" || rawKind === "http" ? rawKind : "all";
    const rawSort = ctx.query.get("sort") ?? "recent";
    const sort = rawSort === "stars" || rawSort === "runs" ? rawSort : "recent";

    const snippets = listPublicSnippets(ctx.state.db, {
      viewerId: ctx.state.user?.id ?? 0,
      query,
      tag: activeTag,
      kind,
      sort,
    });
    const popularTags = listPopularTags(ctx.state.db, 14);
    const StarButton = ctx.state.islands.StarButton;

    return renderPage(ctx, {
      title: "Andromeda Cantina",
      user: ctx.state.user,
      activeNav: "explore",
      children: (
        <>
          <section class="hero-brand">
            <img src="/public/logo.svg" alt="Cantina logo" class="hero-logo" width="144" height="144" />
            <h1>Cantina</h1>
          </section>

          <section class="explore-controls">
            <form method="GET" action="/" class="filter-bar">
              {activeTag ? <input type="hidden" name="tag" value={activeTag} /> : null}
              <div class="search-wrap">
                <Search size={14} />
                <input
                  type="search"
                  name="q"
                  value={query}
                  placeholder="Search snippets, tags, slugs, or authors..."
                  aria-label="Search snippets"
                />
              </div>
              <div class="filter-group">
                <select name="kind" aria-label="Filter by type" value={kind}>
                  <option value="all" selected={kind === "all"}>All types</option>
                  <option value="script" selected={kind === "script"}>Scripts</option>
                  <option value="http" selected={kind === "http"}>HTTP endpoints</option>
                </select>
                <select name="sort" aria-label="Sort snippets" value={sort}>
                  <option value="recent" selected={sort === "recent"}>Recently updated</option>
                  <option value="stars" selected={sort === "stars"}>Most starred</option>
                  <option value="runs" selected={sort === "runs"}>Most run</option>
                </select>
                <button type="submit" class="btn-secondary">Filter</button>
              </div>
            </form>

            {popularTags.length > 0 ? (
              <div class="tag-bar">
                <a href="/" class={!activeTag ? "tag-pill active" : "tag-pill"}>All</a>
                {popularTags.map((t) => (
                  <a
                    key={t.tag}
                    href={`/?tag=${encodeURIComponent(t.tag)}`}
                    class={activeTag === t.tag ? "tag-pill active" : "tag-pill"}
                  >
                    #{t.tag}
                  </a>
                ))}
              </div>
            ) : null}
          </section>

          <section class="snippet-grid">
            {snippets.length === 0 ? (
              <div class="empty-state">
                <h3>No matching snippets</h3>
                <p class="muted">Try a different search or create a new Andromeda snippet.</p>
                <a href="/new" class="btn-primary">Create snippet</a>
              </div>
            ) : (
              snippets.map((snippet) => (
                <SnippetCard key={snippet.id} snippet={snippet} StarButton={StarButton} />
              ))
            )}
          </section>
        </>
      ),
    });
  });

  // Anonymous playground (no sign-in required).
  app.get("/playground", (ctx) => {
    const tplId = ctx.query.get("template") ?? "hello-script";
    const selected = SNIPPET_TEMPLATES.find((t) => t.id === tplId) ?? SNIPPET_TEMPLATES[0];
    const initialLint = lintSnippet(selected.code, selected.kind, selected.config ?? {});
    const SnippetWorkbench = ctx.state.islands.SnippetWorkbench;

    return renderPage(ctx, {
      title: "Playground",
      user: ctx.state.user,
      activeNav: "playground",
      wide: true,
      children: (
        <section class="workbench-shell">
          <div class="playground-head">
            <div>
              <h1>Instant Playground</h1>
              <p class="muted">
                Write, lint, and run TypeScript or Preact JSX on Andromeda without signing in.
              </p>
            </div>
            <div class="template-row">
              {SNIPPET_TEMPLATES.map((tpl) => (
                <a
                  key={tpl.id}
                  href={`/playground?template=${tpl.id}`}
                  class={tpl.id === selected.id ? "template-pill active" : "template-pill"}
                >
                  <span class={tpl.kind === "http" ? "badge badge-http" : "badge badge-script"}>
                    {tpl.kind === "http" ? "HTTP" : "Script"}
                  </span>
                  <strong>{tpl.title}</strong>
                </a>
              ))}
            </div>
          </div>

          <SnippetWorkbench
            snippet={{
              id: 0,
              slug: selected.slug,
              title: selected.title,
              description: selected.description,
              kind: selected.kind,
              visibility: "public",
              tags: selected.tags,
              code: selected.code,
              config: selected.config ?? {},
              ownerUsername: ctx.state.user?.username ?? "guest",
              starCount: 0,
              forkCount: 0,
              runCount: 0,
              viewerStarred: false,
            }}
            isOwner={true}
            isSignedIn={Boolean(ctx.state.user)}
            isPlayground={true}
            liveEndpointUrl=""
            rawUrl=""
            initialRuns={[]}
            initialRevisions={[]}
            initialDiagnostics={initialLint.diagnostics}
          />
        </section>
      ),
    });
  });

  // Create new snippet page.
  app.get("/new", (ctx) => {
    if (!ctx.state.user) {
      return ctx.redirect("/login?next=/new");
    }
    const tplId = ctx.query.get("template") ?? "hello-script";
    const selected = SNIPPET_TEMPLATES.find((t) => t.id === tplId) ?? SNIPPET_TEMPLATES[0];
    const error = ctx.query.get("error") ?? "";

    return renderPage(ctx, {
      title: "New snippet",
      user: ctx.state.user,
      activeNav: "new",
      children: (
        <section class="new-snippet-page">
          <div class="section-head">
            <h1>Create a new snippet</h1>
            <p class="muted">Pick a starter template or write a single-file TypeScript snippet from scratch.</p>
          </div>

          <div class="template-row">
            {SNIPPET_TEMPLATES.map((tpl) => (
              <a
                key={tpl.id}
                href={`/new?template=${tpl.id}`}
                class={tpl.id === selected.id ? "template-pill active" : "template-pill"}
              >
                <span class={tpl.kind === "http" ? "badge badge-http" : "badge badge-script"}>
                  {tpl.kind === "http" ? "HTTP" : "Script"}
                </span>
                <strong>{tpl.title}</strong>
              </a>
            ))}
          </div>

          {error ? <p class="alert-error">{error}</p> : null}

          <form method="POST" action="/new" class="stack-form card-panel">
            <input
              type="hidden"
              name="config_json"
              value={JSON.stringify(selected.config ?? {})}
            />
            <div class="form-row-2">
              <label>
                <span>Title</span>
                <input name="title" type="text" required maxLength={80} value={selected.title} />
              </label>
              <label>
                <span>Slug</span>
                <input name="slug" type="text" required maxLength={64} value={selected.slug} />
              </label>
            </div>
            <div class="form-row-2">
              <label>
                <span>Type</span>
                <select name="kind" value={selected.kind}>
                  <option value="script" selected={selected.kind === "script"}>
                    Script (run on demand)
                  </option>
                  <option value="http" selected={selected.kind === "http"}>
                    HTTP endpoint (export default (req) =&gt; Response)
                  </option>
                </select>
              </label>
              <label>
                <span>Visibility</span>
                <select name="visibility" value="public">
                  <option value="public" selected>Public (listed and forkable)</option>
                  <option value="private">Private (only visible to you)</option>
                </select>
              </label>
            </div>
            <div class="form-row-2">
              <label>
                <span>Description (Markdown supported)</span>
                <input
                  name="description"
                  type="text"
                  maxLength={500}
                  value={selected.description}
                  placeholder="What does this snippet do?"
                />
              </label>
              <label>
                <span>Tags (comma separated)</span>
                <input
                  name="tags"
                  type="text"
                  maxLength={120}
                  value={selected.tags}
                  placeholder="api, preact, crypto"
                />
              </label>
            </div>
            <label>
              <span>Code (TypeScript)</span>
              <textarea
                name="code"
                rows={16}
                required
                spellCheck={false}
                class="code-textarea"
                value={selected.code}
              >{selected.code}</textarea>
            </label>
            <div class="form-actions">
              <button type="submit" class="btn-primary">Create &amp; open workbench</button>
              <a href="/" class="btn-secondary">Cancel</a>
            </div>
          </form>
        </section>
      ),
    });
  });

  app.post("/new", async (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.redirect("/login?next=/new");

    const form = await ctx.req.formData();
    const title = String(form.get("title") ?? "").trim().slice(0, 80);
    const rawSlug = normalizeSlug(String(form.get("slug") ?? title));
    const description = String(form.get("description") ?? "").trim().slice(0, 2000);
    const rawKind = String(form.get("kind") ?? "script");
    const rawVis = String(form.get("visibility") ?? "public");
    const tags = normalizeTags(String(form.get("tags") ?? ""));
    const code = String(form.get("code") ?? "");
    const config = parseSnippetConfig(String(form.get("config_json") ?? "{}"));

    if (!title || !code.trim()) {
      return ctx.redirect("/new?error=" + encodeURIComponent("Title and code are required."));
    }

    const slug = rawSlug && SLUG_RE.test(rawSlug)
      ? findAvailableSlug(ctx.state.db, user.id, rawSlug)
      : findAvailableSlug(ctx.state.db, user.id, "snippet");

    const created = createSnippet(ctx.state.db, {
      ownerId: user.id,
      slug,
      title,
      description,
      kind: isSnippetKind(rawKind) ? rawKind : "script",
      visibility: isSnippetVisibility(rawVis) ? rawVis : "public",
      tags,
      code,
      config,
    });

    return ctx.redirect(snippetPath(user.username, created.slug));
  });

  // Environment variables and personal access tokens settings page.
  app.get("/settings/env", (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.redirect("/login?next=/settings/env");

    const vars = listUserEnvVars(ctx.state.db, user.id);
    const tokens = listUserTokens(ctx.state.db, user.id);
    const flashToken = String(ctx.state.session.get("flashNewToken") ?? "");
    if (flashToken) ctx.state.session.delete("flashNewToken");
    const error = ctx.query.get("error") ?? "";
    const saved = ctx.query.get("saved") ?? "";
    const tokenStatus = ctx.query.get("token") ?? "";

    return renderPage(ctx, {
      title: "Secrets & tokens",
      user,
      activeNav: "env",
      children: (
        <section class="settings-page">
          <div class="section-head">
            <h1><KeyRound size={20} /> Environment variables</h1>
            <p class="muted">
              Secrets are encrypted at rest with AES-GCM and injected into your own snippets via{" "}
              <code>import &#123; env &#125; from &quot;andromeda:process&quot;</code>.
              They are never exposed to other users or to forks.
            </p>
          </div>

          {error ? <p class="alert-error">{error}</p> : null}
          {saved === "ok" ? <p class="alert-ok">Environment variable saved and encrypted.</p> : null}
          {saved === "deleted" ? <p class="alert-ok">Environment variable removed.</p> : null}

          <form method="POST" action="/settings/env" class="card-panel stack-form">
            <input type="hidden" name="action" value="set" />
            <div class="form-row-2">
              <label>
                <span>Key</span>
                <input name="key" type="text" required placeholder="API_TOKEN" />
              </label>
              <label>
                <span>Value</span>
                <input name="value" type="password" required placeholder="sk_live_..." />
              </label>
            </div>
            <div>
              <button type="submit" class="btn-primary">Save variable</button>
            </div>
          </form>

          <div class="card-panel env-list">
            <h2>Saved variables ({vars.length})</h2>
            {vars.length === 0 ? (
              <p class="muted">No environment variables configured yet.</p>
            ) : (
              <table class="env-table">
                <thead>
                  <tr>
                    <th>Key</th>
                    <th>Value</th>
                    <th>Updated</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {vars.map((v) => (
                    <tr key={v.id}>
                      <td><code>{v.key}</code></td>
                      <td class="muted"><code>••••••••</code></td>
                      <td class="muted">{formatRelativeTime(v.updated_at)}</td>
                      <td class="env-actions">
                        <form method="POST" action="/settings/env">
                          <input type="hidden" name="action" value="delete" />
                          <input type="hidden" name="key" value={v.key} />
                          <button type="submit" class="btn-danger-sm" title="Delete variable">
                            <Trash2 size={13} /> Delete
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div class="section-head" style="margin-top: 32px">
            <h2>Personal access tokens</h2>
            <p class="muted">
              Use a Bearer token (<code>Authorization: Bearer ctn_...</code>) to invoke your
              private HTTP endpoints or fetch private raw snippet URLs from curl and webhooks.
            </p>
          </div>

          {flashToken ? (
            <div class="alert-ok">
              <strong>Copy your new token now</strong> (it will not be shown again):{" "}
              <code>{flashToken}</code>
            </div>
          ) : null}
          {tokenStatus === "deleted" ? <p class="alert-ok">Access token revoked.</p> : null}

          <form method="POST" action="/settings/tokens" class="card-panel stack-form">
            <input type="hidden" name="action" value="create" />
            <div class="form-row-2">
              <label>
                <span>Token name</span>
                <input name="name" type="text" required maxLength={60} placeholder="GitHub Actions webhook" />
              </label>
              <div style="display:flex;align-items:flex-end">
                <button type="submit" class="btn-primary">Generate token</button>
              </div>
            </div>
          </form>

          <div class="card-panel env-list">
            <h2>Active tokens ({tokens.length})</h2>
            {tokens.length === 0 ? (
              <p class="muted">No personal access tokens created yet.</p>
            ) : (
              <table class="env-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Prefix</th>
                    <th>Last used</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {tokens.map((t) => (
                    <tr key={t.id}>
                      <td>{t.name}</td>
                      <td><code>{t.token_prefix}...</code></td>
                      <td class="muted">{t.last_used_at ? formatRelativeTime(t.last_used_at) : "Never"}</td>
                      <td class="env-actions">
                        <form method="POST" action="/settings/tokens">
                          <input type="hidden" name="action" value="delete" />
                          <input type="hidden" name="token_id" value={String(t.id)} />
                          <button type="submit" class="btn-danger-sm">
                            <Trash2 size={13} /> Revoke
                          </button>
                        </form>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      ),
    });
  });

  // User profile at /@username.
  app.get("/:handle", (ctx) => {
    const handle = ctx.params.handle ?? "";
    if (!handle.startsWith("@")) {
      return renderPage(
        ctx,
        {
          title: "Not found",
          user: ctx.state.user,
          children: (
            <div class="empty-state">
              <h1>404</h1>
              <p class="muted">That page does not exist.</p>
              <a href="/" class="btn-secondary">Back to Explore</a>
            </div>
          ),
        },
        404,
      );
    }

    const username = normalizeUsername(handle);
    const profile = findUserByUsername(ctx.state.db, username);
    if (!profile) {
      return renderPage(
        ctx,
        {
          title: "User not found",
          user: ctx.state.user,
          children: (
            <div class="empty-state">
              <h1>@{username} not found</h1>
              <a href="/" class="btn-secondary">Back to Explore</a>
            </div>
          ),
        },
        404,
      );
    }

    const viewerId = ctx.state.user?.id ?? 0;
    const isSelf = viewerId === profile.id;
    const snippets = listUserSnippets(ctx.state.db, profile.id, viewerId);
    const totalStars = snippets.reduce((sum, s) => sum + s.star_count, 0);
    const totalRuns = snippets.reduce((sum, s) => sum + s.run_count, 0);
    const StarButton = ctx.state.islands.StarButton;

    return renderPage(ctx, {
      title: `@${profile.username}`,
      user: ctx.state.user,
      activeNav: isSelf ? "profile" : undefined,
      children: (
        <>
          <section class="profile-header">
            <div class="profile-identity-wrap">
              <div
                class="profile-avatar"
                dangerouslySetInnerHTML={{ __html: avatarHtml(profile.username, 68) }}
              />
              <div>
                <h1>{profile.display_name || profile.username}</h1>
                <p class="profile-handle">@{profile.username}</p>
                {profile.bio ? <p class="muted">{profile.bio}</p> : null}
              </div>
            </div>
            <div class="profile-stats">
              <div><strong>{snippets.length}</strong><span>Snippets</span></div>
              <div><strong>{totalStars}</strong><span>Stars</span></div>
              <div><strong>{totalRuns}</strong><span>Runs</span></div>
            </div>
          </section>

          <section class="snippet-grid">
            {snippets.length === 0 ? (
              <div class="empty-state">
                <h3>No snippets yet</h3>
                {isSelf ? (
                  <a href="/new" class="btn-primary">Create your first snippet</a>
                ) : (
                  <p class="muted">@{profile.username} has not published any public snippets yet.</p>
                )}
              </div>
            ) : (
              snippets.map((snippet) => (
                <SnippetCard key={snippet.id} snippet={snippet} StarButton={StarButton} />
              ))
            )}
          </section>
        </>
      ),
    });
  });

  // Snippet workbench at /@username/:slug.
  app.get("/:handle/:slug", (ctx) => {
    const handle = ctx.params.handle ?? "";
    const slug = (ctx.params.slug ?? "").trim();
    if (!handle.startsWith("@")) {
      return renderPage(
        ctx,
        {
          title: "Not found",
          user: ctx.state.user,
          children: (
            <div class="empty-state">
              <h1>404</h1>
              <a href="/" class="btn-secondary">Back to Explore</a>
            </div>
          ),
        },
        404,
      );
    }

    const username = normalizeUsername(handle);
    const viewer = ctx.state.user;
    const snippet = getSnippetByOwnerAndSlug(ctx.state.db, username, slug, viewer?.id ?? 0);

    if (!snippet || (snippet.visibility === "private" && snippet.owner_id !== viewer?.id)) {
      return renderPage(
        ctx,
        {
          title: "Snippet not found",
          user: viewer,
          children: (
            <div class="empty-state">
              <h1>Snippet not found</h1>
              <p class="muted">This snippet does not exist or is private.</p>
              <a href="/" class="btn-secondary">Back to Explore</a>
            </div>
          ),
        },
        404,
      );
    }

    const isOwner = viewer?.id === snippet.owner_id;
    const runs = listRuns(ctx.state.db, snippet.id, 15);
    const revisions = listRevisions(ctx.state.db, snippet.id, 20);
    const snippetConfig = parseSnippetConfig(snippet.config_json);
    const initialLint = lintSnippet(snippet.code, snippet.kind, snippetConfig);
    const descriptionHtml = snippet.description ? renderMarkdown(snippet.description) : "";
    const liveEndpointUrl = `${ctx.state.publicOrigin}${endpointPath(snippet.owner_username, snippet.slug)}`;
    const rawUrl = `${ctx.state.publicOrigin}${rawSnippetPath(snippet.owner_username, snippet.slug, Boolean(snippetConfig.jsx))}`;
    const SnippetWorkbench = ctx.state.islands.SnippetWorkbench;

    return renderPage(ctx, {
      title: `@${snippet.owner_username}/${snippet.slug}`,
      user: viewer,
      wide: true,
      children: (
        <section class="workbench-shell">
          <div class="workbench-crumb">
            <a class="author-link" href={profilePath(snippet.owner_username)}>
              <span
                class="avatar avatar-xs"
                dangerouslySetInnerHTML={{ __html: avatarHtml(snippet.owner_username, 20) }}
              />
              <span>@{snippet.owner_username}</span>
            </a>
            <span class="muted">/</span>
            <strong>{snippet.slug}</strong>
            {parseTags(snippet.tags).map((tag) => (
              <a key={tag} class="tag-pill" href={`/?tag=${encodeURIComponent(tag)}`}>
                #{tag}
              </a>
            ))}
            {snippet.forked_from_username && snippet.forked_from_slug ? (
              <span class="fork-lineage">
                <GitFork size={12} /> forked from{" "}
                <a href={snippetPath(snippet.forked_from_username, snippet.forked_from_slug)}>
                  @{snippet.forked_from_username}/{snippet.forked_from_slug}
                </a>
              </span>
            ) : null}
          </div>

          <SnippetWorkbench
            snippet={{
              id: snippet.id,
              slug: snippet.slug,
              title: snippet.title,
              description: snippet.description,
              kind: snippet.kind,
              visibility: snippet.visibility,
              tags: snippet.tags,
              code: snippet.code,
              config: snippetConfig,
              ownerUsername: snippet.owner_username,
              starCount: snippet.star_count,
              forkCount: snippet.fork_count,
              runCount: snippet.run_count,
              viewerStarred: Boolean(snippet.viewer_starred),
            }}
            isOwner={isOwner}
            isSignedIn={Boolean(viewer)}
            liveEndpointUrl={liveEndpointUrl}
            rawUrl={rawUrl}
            initialRuns={runs}
            initialRevisions={revisions}
            initialDiagnostics={initialLint.diagnostics}
          />

          {descriptionHtml ? (
            <div class="readme-panel">
              <h2>Notes</h2>
              <div class="markdown-body" dangerouslySetInnerHTML={{ __html: descriptionHtml }} />
            </div>
          ) : null}
        </section>
      ),
    });
  });
}
