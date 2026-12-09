// JSON API routes for snippets, execution, forking, starring, revisions, and env vars.

import type { App } from "persei";
import type { CantinaState } from "../context.ts";
import { generateAccessToken, hashAccessToken } from "../crypto.ts";
import {
  createSnippet,
  createUserToken,
  deleteSnippet,
  deleteUserEnvVar,
  deleteUserToken,
  findAvailableSlug,
  forkSnippet,
  getRevision,
  getSnippetById,
  getUserEnvMap,
  listRevisions,
  listRuns,
  recordRun,
  setSnippetStar,
  updateSnippet,
  upsertUserEnvVar,
} from "../db.ts";
import { publishRun, subscribeRuns } from "../events.ts";
import {
  endpointPath,
  ENV_KEY_RE,
  isSnippetKind,
  isSnippetVisibility,
  normalizeSlug,
  normalizeTags,
  parseSnippetConfig,
  sanitizeSnippetConfig,
  SLUG_RE,
  snippetPath,
  type SnippetConfig,
} from "../helpers.ts";
import { bytesToBase64, runHttpSnippet, runScriptSnippet } from "../runner.ts";
import { lintSnippet } from "../lint.ts";

function formatTypeScript(source: string): string {
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  let indent = 0;
  let inTemplate = false;
  const out: string[] = [];

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
      continue;
    }
    if (inTemplate) {
      out.push(raw.replace(/\s+$/, ""));
      const backticks = (raw.replace(/\\`/g, "").match(/`/g) ?? []).length;
      if (backticks % 2 === 1) inTemplate = false;
      continue;
    }

    if (/^[}\])]/.test(trimmed)) {
      indent = Math.max(0, indent - 1);
    }

    out.push("  ".repeat(indent) + trimmed);

    const codeOnly = trimmed
      .replace(/\/\/.*$/, "")
      .replace(/"(?:\\.|[^"\\])*"/g, '""')
      .replace(/'(?:\\.|[^'\\])*'/g, "''");
    const backticks = (codeOnly.replace(/\\`/g, "").match(/`/g) ?? []).length;
    if (backticks % 2 === 1) {
      inTemplate = true;
      continue;
    }

    const opens = (codeOnly.match(/[{(\[]/g) ?? []).length;
    const closes = (codeOnly.match(/[})\]]/g) ?? []).length;
    const delta = opens - closes;
    if (delta > 0) {
      indent += delta;
    } else if (delta < 0 && !/^[}\])]/.test(trimmed)) {
      indent = Math.max(0, indent + delta);
    }
  }

  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out.join("\n") + "\n";
}

export function registerApiRoutes(app: App<CantinaState>): void {
  // Fast in-process OXC syntax and Andromeda static linter.
  app.post("/api/lint", async (ctx) => {
    const body = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>;
    const code = typeof body.code === "string" ? body.code : "";
    const kind = isSnippetKind(body.kind) ? body.kind : "script";
    const config = sanitizeSnippetConfig(body.config);
    if (code.length > 256 * 1024) {
      return ctx.json({ error: "Snippet exceeds 256 KiB limit." }, { status: 400 });
    }
    return ctx.json(lintSnippet(code, kind, config));
  });

  // Format TypeScript/TSX source code.
  app.post("/api/format", async (ctx) => {
    const body = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>;
    const code = typeof body.code === "string" ? body.code : "";
    if (code.length > 256 * 1024) {
      return ctx.json({ error: "Snippet exceeds 256 KiB limit." }, { status: 400 });
    }
    return ctx.json({ code: formatTypeScript(code) });
  });

  // Anonymous playground execution (no login required, no secrets injected).
  app.post("/api/playground/run", async (ctx) => {
    const body = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>;
    const code = typeof body.code === "string" ? body.code : "";
    const kind = isSnippetKind(body.kind) ? body.kind : "script";
    const config = sanitizeSnippetConfig(body.config);
    if (!code.trim()) return ctx.json({ error: "Code cannot be empty." }, { status: 400 });
    if (code.length > 128 * 1024) return ctx.json({ error: "Playground snippet exceeds 128 KiB." }, { status: 400 });

    if (kind === "script") {
      const result = await runScriptSnippet(code, {}, config);
      return ctx.json({ kind: "script", result });
    }

    const method = String(body.method ?? "GET").toUpperCase();
    const rawSubpath = String(body.path ?? "").trim();
    const suffix = rawSubpath
      ? rawSubpath.startsWith("/") || rawSubpath.startsWith("?")
        ? rawSubpath
        : `/${rawSubpath}`
      : "";
    const targetUrl = `${ctx.state.publicOrigin}/playground${suffix}`;
    const headers: Record<string, string> = {};
    if (body.headers && typeof body.headers === "object") {
      for (const [k, v] of Object.entries(body.headers as Record<string, unknown>)) {
        if (k.trim()) headers[k.trim().toLowerCase()] = String(v ?? "");
      }
    }
    const rawBody = typeof body.body === "string" ? body.body : "";
    const result = await runHttpSnippet(
      code,
      {
        method,
        url: targetUrl,
        headers,
        bodyBase64: bytesToBase64(new TextEncoder().encode(rawBody)),
      },
      {},
      config,
    );
    return ctx.json({
      kind: "http",
      result: {
        status: result.status,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        stdout: result.stdout,
        stderr: result.stderr,
        httpStatus: result.httpStatus,
        responseHeaders: result.responseHeaders,
        responseText: new TextDecoder().decode(result.responseBody),
      },
    });
  });

  // Create a new snippet.
  app.post("/api/snippets", async (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.json({ error: "Sign in to create snippets." }, { status: 401 });

    const body = (await ctx.req.json()) as Record<string, unknown>;
    const title = String(body.title ?? "").trim().slice(0, 80);
    const rawSlug = normalizeSlug(String(body.slug ?? title));
    const description = String(body.description ?? "").trim().slice(0, 2000);
    const kind = isSnippetKind(body.kind) ? body.kind : "script";
    const visibility = isSnippetVisibility(body.visibility) ? body.visibility : "public";
    const tags = normalizeTags(String(body.tags ?? ""));
    const code = String(body.code ?? "");
    const config = sanitizeSnippetConfig(body.config);

    if (!title) return ctx.json({ error: "Title is required." }, { status: 400 });
    if (!code.trim()) return ctx.json({ error: "Code cannot be empty." }, { status: 400 });
    if (code.length > 256 * 1024) return ctx.json({ error: "Snippet exceeds 256 KiB limit." }, { status: 400 });

    const slug = rawSlug && SLUG_RE.test(rawSlug)
      ? findAvailableSlug(ctx.state.db, user.id, rawSlug)
      : findAvailableSlug(ctx.state.db, user.id, "snippet");

    const created = createSnippet(ctx.state.db, {
      ownerId: user.id,
      slug,
      title,
      description,
      kind,
      visibility,
      tags,
      code,
      config,
    });

    return ctx.json(
      {
        id: created.id,
        slug: created.slug,
        url: snippetPath(user.username, created.slug),
        endpointUrl: created.kind === "http" ? endpointPath(user.username, created.slug) : null,
      },
      201,
    );
  });

  // Update a snippet owned by the signed-in user.
  app.put("/api/snippets/:id", async (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.json({ error: "Sign in to edit snippets." }, { status: 401 });

    const id = Number(ctx.params.id);
    const snippet = getSnippetById(ctx.state.db, id, user.id);
    if (!snippet) return ctx.json({ error: "Snippet not found." }, { status: 404 });
    if (snippet.owner_id !== user.id) return ctx.json({ error: "Forbidden." }, { status: 403 });

    const body = (await ctx.req.json()) as Record<string, unknown>;
    const patch: {
      title?: string;
      slug?: string;
      description?: string;
      kind?: "script" | "http";
      visibility?: "public" | "private";
      tags?: string;
      code?: string;
      config?: SnippetConfig;
    } = {};

    if (body.title !== undefined) {
      const title = String(body.title).trim().slice(0, 80);
      if (!title) return ctx.json({ error: "Title cannot be empty." }, { status: 400 });
      patch.title = title;
    }
    if (body.slug !== undefined) {
      const slug = normalizeSlug(String(body.slug));
      if (!SLUG_RE.test(slug)) return ctx.json({ error: "Invalid slug format." }, { status: 400 });
      patch.slug = slug;
    }
    if (body.description !== undefined) {
      patch.description = String(body.description).trim().slice(0, 2000);
    }
    if (body.kind !== undefined) {
      if (!isSnippetKind(body.kind)) return ctx.json({ error: "Invalid snippet kind." }, { status: 400 });
      patch.kind = body.kind;
    }
    if (body.visibility !== undefined) {
      if (!isSnippetVisibility(body.visibility)) {
        return ctx.json({ error: "Invalid visibility." }, { status: 400 });
      }
      patch.visibility = body.visibility;
    }
    if (body.tags !== undefined) {
      patch.tags = normalizeTags(String(body.tags));
    }
    if (body.code !== undefined) {
      const code = String(body.code);
      if (!code.trim()) return ctx.json({ error: "Code cannot be empty." }, { status: 400 });
      if (code.length > 256 * 1024) return ctx.json({ error: "Snippet exceeds 256 KiB limit." }, { status: 400 });
      patch.code = code;
    }
    if (body.config !== undefined) {
      patch.config = sanitizeSnippetConfig(body.config);
    }

    try {
      const updated = updateSnippet(ctx.state.db, id, patch)!;
      return ctx.json({
        snippet: updated,
        url: snippetPath(user.username, updated.slug),
        endpointUrl: updated.kind === "http" ? endpointPath(user.username, updated.slug) : null,
        revisions: listRevisions(ctx.state.db, id),
      });
    } catch {
      return ctx.json({ error: "A snippet with that slug already exists in your account." }, { status: 409 });
    }
  });

  // Delete a snippet owned by the signed-in user.
  app.delete("/api/snippets/:id", (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.json({ error: "Sign in to delete snippets." }, { status: 401 });

    const id = Number(ctx.params.id);
    const snippet = getSnippetById(ctx.state.db, id, user.id);
    if (!snippet) return ctx.json({ error: "Snippet not found." }, { status: 404 });
    if (snippet.owner_id !== user.id) return ctx.json({ error: "Forbidden." }, { status: 403 });

    deleteSnippet(ctx.state.db, id);
    return ctx.json({ deleted: true, redirect: `/@${user.username}` });
  });

  // Execute a snippet (script or HTTP test invocation).
  app.post("/api/snippets/:id/run", async (ctx) => {
    const id = Number(ctx.params.id);
    const viewer = ctx.state.user;
    const snippet = getSnippetById(ctx.state.db, id, viewer?.id ?? 0);
    if (!snippet) return ctx.json({ error: "Snippet not found." }, { status: 404 });
    if (snippet.visibility === "private" && snippet.owner_id !== viewer?.id) {
      return ctx.json({ error: "Forbidden." }, { status: 403 });
    }

    const body = (await ctx.req.json().catch(() => ({}))) as Record<string, unknown>;
    const isOwner = viewer?.id === snippet.owner_id;
    // Allow running unsaved buffer changes if the owner passes `code` directly.
    const codeToRun = isOwner && typeof body.code === "string" && body.code.trim()
      ? body.code
      : snippet.code;
    const kindToRun = isOwner && isSnippetKind(body.kind) ? body.kind : snippet.kind;
    const configToRun = isOwner && body.config !== undefined
      ? sanitizeSnippetConfig(body.config)
      : parseSnippetConfig(snippet.config_json);

    // Only inject the owner's secret env vars when the owner runs their own snippet.
    const userEnv = isOwner
      ? await getUserEnvMap(ctx.state.db, snippet.owner_id, ctx.state.encryptionKey)
      : {};

    if (kindToRun === "script") {
      const result = await runScriptSnippet(codeToRun, userEnv, configToRun);
      const run = recordRun(ctx.state.db, {
        snippetId: snippet.id,
        trigger: "manual",
        status: result.status,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        stdout: result.stdout,
        stderr: result.stderr,
      });
      publishRun(snippet.id, run);
      return ctx.json({ kind: "script", result, run });
    }

    const method = String(body.method ?? "GET").toUpperCase();
    const rawSubpath = String(body.path ?? "").trim();
    const suffix = rawSubpath
      ? rawSubpath.startsWith("/") || rawSubpath.startsWith("?")
        ? rawSubpath
        : `/${rawSubpath}`
      : "";
    const targetUrl = `${ctx.state.publicOrigin}${endpointPath(snippet.owner_username, snippet.slug)}${suffix}`;

    const headers: Record<string, string> = {};
    if (body.headers && typeof body.headers === "object") {
      for (const [k, v] of Object.entries(body.headers as Record<string, unknown>)) {
        if (k.trim()) headers[k.trim().toLowerCase()] = String(v ?? "");
      }
    }
    const rawBody = typeof body.body === "string" ? body.body : "";
    const bodyBytes = new TextEncoder().encode(rawBody);

    const result = await runHttpSnippet(
      codeToRun,
      {
        method,
        url: targetUrl,
        headers,
        bodyBase64: bytesToBase64(bodyBytes),
      },
      userEnv,
      configToRun,
    );

    const run = recordRun(ctx.state.db, {
      snippetId: snippet.id,
      trigger: "http",
      status: result.status,
      exitCode: result.exitCode,
      httpMethod: method,
      httpPath: `${endpointPath(snippet.owner_username, snippet.slug)}${suffix}`,
      httpStatus: result.httpStatus,
      durationMs: result.durationMs,
      stdout: result.stdout,
      stderr: result.stderr,
    });
    publishRun(snippet.id, run);

    const responseText = new TextDecoder().decode(result.responseBody);
    return ctx.json({
      kind: "http",
      result: {
        status: result.status,
        exitCode: result.exitCode,
        durationMs: result.durationMs,
        stdout: result.stdout,
        stderr: result.stderr,
        httpStatus: result.httpStatus,
        responseHeaders: result.responseHeaders,
        responseText,
      },
      run,
    });
  });

  // Fork a public snippet into the signed-in user's account.
  app.post("/api/snippets/:id/fork", (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.json({ error: "Sign in to fork snippets." }, { status: 401 });

    const id = Number(ctx.params.id);
    const source = getSnippetById(ctx.state.db, id, user.id);
    if (!source) return ctx.json({ error: "Snippet not found." }, { status: 404 });
    if (source.visibility === "private" && source.owner_id !== user.id) {
      return ctx.json({ error: "Cannot fork a private snippet." }, { status: 403 });
    }

    const forked = forkSnippet(ctx.state.db, source, user.id);
    return ctx.json({
      id: forked.id,
      slug: forked.slug,
      url: snippetPath(user.username, forked.slug),
    }, { status: 201 });
  });

  // Star or unstar a snippet.
  app.post("/api/snippets/:id/star", (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.json({ error: "Sign in to star snippets." }, { status: 401 });

    const id = Number(ctx.params.id);
    const snippet = getSnippetById(ctx.state.db, id, user.id);
    if (!snippet) return ctx.json({ error: "Snippet not found." }, { status: 404 });
    if (snippet.visibility === "private" && snippet.owner_id !== user.id) {
      return ctx.json({ error: "Forbidden." }, { status: 403 });
    }

    return ctx.json(setSnippetStar(ctx.state.db, user.id, id, true));
  });

  app.delete("/api/snippets/:id/star", (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.json({ error: "Sign in to star snippets." }, { status: 401 });

    const id = Number(ctx.params.id);
    return ctx.json(setSnippetStar(ctx.state.db, user.id, id, false));
  });

  // Fetch recent runs.
  app.get("/api/snippets/:id/runs", (ctx) => {
    const id = Number(ctx.params.id);
    const viewer = ctx.state.user;
    const snippet = getSnippetById(ctx.state.db, id, viewer?.id ?? 0);
    if (!snippet) return ctx.json({ error: "Snippet not found." }, { status: 404 });
    if (snippet.visibility === "private" && snippet.owner_id !== viewer?.id) {
      return ctx.json({ error: "Forbidden." }, { status: 403 });
    }
    return ctx.json({ runs: listRuns(ctx.state.db, id) });
  });

  // Live Server-Sent Events stream for snippet runs.
  app.get("/api/snippets/:id/runs/stream", (ctx) => {
    const id = Number(ctx.params.id);
    const viewer = ctx.state.user;
    const snippet = getSnippetById(ctx.state.db, id, viewer?.id ?? 0);
    if (!snippet) return ctx.json({ error: "Snippet not found." }, { status: 404 });
    if (snippet.visibility === "private" && snippet.owner_id !== viewer?.id) {
      return ctx.json({ error: "Forbidden." }, { status: 403 });
    }

    const encoder = new TextEncoder();
    let unsubscribe: (() => void) | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(": connected\n\n"));
        unsubscribe = subscribeRuns(id, (run) => {
          controller.enqueue(encoder.encode(`event: run\ndata: ${JSON.stringify(run)}\n\n`));
        });
        pingTimer = setInterval(() => {
          try {
            controller.enqueue(encoder.encode(": ping\n\n"));
          } catch {
            if (pingTimer) clearInterval(pingTimer);
            unsubscribe?.();
          }
        }, 20_000);
      },
      cancel() {
        if (pingTimer) clearInterval(pingTimer);
        unsubscribe?.();
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "content-type": "text/event-stream; charset=utf-8",
        "cache-control": "no-cache",
        connection: "keep-alive",
      },
    });
  });

  // Fetch revisions or restore a previous revision.
  app.get("/api/snippets/:id/revisions", (ctx) => {
    const id = Number(ctx.params.id);
    const viewer = ctx.state.user;
    const snippet = getSnippetById(ctx.state.db, id, viewer?.id ?? 0);
    if (!snippet) return ctx.json({ error: "Snippet not found." }, { status: 404 });
    if (snippet.visibility === "private" && snippet.owner_id !== viewer?.id) {
      return ctx.json({ error: "Forbidden." }, { status: 403 });
    }
    return ctx.json({ revisions: listRevisions(ctx.state.db, id) });
  });

  app.post("/api/snippets/:id/revisions", async (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.json({ error: "Sign in to restore revisions." }, { status: 401 });

    const id = Number(ctx.params.id);
    const snippet = getSnippetById(ctx.state.db, id, user.id);
    if (!snippet) return ctx.json({ error: "Snippet not found." }, { status: 404 });
    if (snippet.owner_id !== user.id) return ctx.json({ error: "Forbidden." }, { status: 403 });

    const body = (await ctx.req.json()) as { version?: number };
    const rev = getRevision(ctx.state.db, id, Number(body.version));
    if (!rev) return ctx.json({ error: "Revision not found." }, { status: 404 });

    updateSnippet(ctx.state.db, id, { code: rev.code });
    return ctx.json({ code: rev.code, revisions: listRevisions(ctx.state.db, id) });
  });

  // Manage per-user environment variables (form POST from /settings/env).
  app.post("/settings/env", async (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.redirect("/login?next=/settings/env");

    const form = await ctx.req.formData();
    const action = String(form.get("action") ?? "set");
    const key = String(form.get("key") ?? "").trim().toUpperCase();

    if (action === "delete") {
      if (key) deleteUserEnvVar(ctx.state.db, user.id, key);
      return ctx.redirect("/settings/env?saved=deleted");
    }

    const value = String(form.get("value") ?? "");
    if (!ENV_KEY_RE.test(key)) {
      return ctx.redirect(
        "/settings/env?error=" +
          encodeURIComponent("Key must start with a letter or underscore and use only A-Z, 0-9, and _."),
      );
    }
    if (key.startsWith("CANTINA_") || key === "PATH" || key === "HOME" || key === "TMPDIR") {
      return ctx.redirect(
        "/settings/env?error=" + encodeURIComponent("That environment variable name is reserved."),
      );
    }

    await upsertUserEnvVar(ctx.state.db, user.id, key, value, ctx.state.encryptionKey);
    return ctx.redirect("/settings/env?saved=ok");
  });

  // Manage personal bearer access tokens for private HTTP endpoints and raw URLs.
  app.post("/settings/tokens", async (ctx) => {
    const user = ctx.state.user;
    if (!user) return ctx.redirect("/login?next=/settings/env");

    const form = await ctx.req.formData();
    const action = String(form.get("action") ?? "create");

    if (action === "delete") {
      const tokenId = Number(form.get("token_id"));
      if (Number.isInteger(tokenId) && tokenId > 0) {
        deleteUserToken(ctx.state.db, user.id, tokenId);
      }
      return ctx.redirect("/settings/env?token=deleted");
    }

    const name = String(form.get("name") ?? "").trim().slice(0, 60) || "API token";
    const { token, prefix } = generateAccessToken();
    const hash = await hashAccessToken(token);
    createUserToken(ctx.state.db, user.id, name, hash, prefix);
    ctx.state.session.set("flashNewToken", token);
    return ctx.redirect("/settings/env?token=created");
  });
}
