// Authentication routes for Andromeda Cantina.

import { hashPassword, signIn, signOut, verifyPassword } from "persei";
import type { App } from "persei";
import { Github } from "lucide-preact";
import type { CantinaState } from "../context.ts";
import { createUser, findUserByUsername } from "../db.ts";
import { normalizeUsername, USERNAME_RE } from "../helpers.ts";
import { renderPage } from "../layout.tsx";

export function registerAuthRoutes(app: App<CantinaState>): void {
  app.get("/login", (ctx) => {
    if (ctx.state.user) return ctx.redirect("/");
    const error = ctx.query.get("error") ?? "";
    const next = ctx.query.get("next") ?? "";
    return renderPage(ctx, {
      title: "Sign in",
      user: null,
      children: (
        <section class="auth-card">
          <h1>Sign in to Cantina</h1>
          <p class="muted">Run and host single-file Andromeda snippets and HTTP endpoints.</p>
          {error ? <p class="alert-error">{error}</p> : null}
          {ctx.state.githubAuthEnabled ? (
            <div class="oauth-block">
              <a href="/auth/github/login" class="btn-secondary btn-full">
                <Github size={16} /> Continue with GitHub
              </a>
              <div class="divider"><span>or</span></div>
            </div>
          ) : null}
          <form method="POST" action="/login" class="stack-form">
            {next ? <input type="hidden" name="next" value={next} /> : null}
            <label>
              <span>Username</span>
              <input name="username" type="text" required autoComplete="username" placeholder="pilot" />
            </label>
            <label>
              <span>Password</span>
              <input name="password" type="password" required autoComplete="current-password" />
            </label>
            <button type="submit" class="btn-primary btn-full">Sign in</button>
          </form>
          <p class="auth-switch">
            New here? <a href="/signup">Create an account</a>
          </p>
        </section>
      ),
    });
  });

  app.post("/login", async (ctx) => {
    const form = await ctx.req.formData();
    const username = normalizeUsername(String(form.get("username") ?? ""));
    const password = String(form.get("password") ?? "");
    const next = String(form.get("next") ?? "");

    const user = findUserByUsername(ctx.state.db, username);
    const valid = user && user.password_hash.startsWith("pbkdf2$")
      ? await verifyPassword(password, user.password_hash)
      : false;

    if (!user || !valid) {
      return ctx.redirect("/login?error=" + encodeURIComponent("Invalid username or password."));
    }

    await signIn(ctx, String(user.id));
    const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/";
    return ctx.redirect(safeNext);
  });

  app.get("/signup", (ctx) => {
    if (ctx.state.user) return ctx.redirect("/");
    const error = ctx.query.get("error") ?? "";
    return renderPage(ctx, {
      title: "Create account",
      user: null,
      children: (
        <section class="auth-card">
          <h1>Create your account</h1>
          <p class="muted">Publish scripts, host HTTP endpoints, and store secret environment variables.</p>
          {error ? <p class="alert-error">{error}</p> : null}
          {ctx.state.githubAuthEnabled ? (
            <div class="oauth-block">
              <a href="/auth/github/login" class="btn-secondary btn-full">
                <Github size={16} /> Continue with GitHub
              </a>
              <div class="divider"><span>or</span></div>
            </div>
          ) : null}
          <form method="POST" action="/signup" class="stack-form">
            <label>
              <span>Username</span>
              <input
                name="username"
                type="text"
                required
                minLength={3}
                maxLength={30}
                autoComplete="username"
                placeholder="skywalker"
              />
              <small class="field-hint">Lowercase letters, numbers, hyphens, or underscores.</small>
            </label>
            <label>
              <span>Display name</span>
              <input name="display_name" type="text" maxLength={50} placeholder="Luke Skywalker" />
            </label>
            <label>
              <span>Password</span>
              <input
                name="password"
                type="password"
                required
                minLength={8}
                autoComplete="new-password"
              />
              <small class="field-hint">At least 8 characters.</small>
            </label>
            <button type="submit" class="btn-primary btn-full">Create account</button>
          </form>
          <p class="auth-switch">
            Already have an account? <a href="/login">Sign in</a>
          </p>
        </section>
      ),
    });
  });

  app.post("/signup", async (ctx) => {
    const form = await ctx.req.formData();
    const username = normalizeUsername(String(form.get("username") ?? ""));
    const displayName = String(form.get("display_name") ?? "").trim().slice(0, 50);
    const password = String(form.get("password") ?? "");

    if (!USERNAME_RE.test(username)) {
      return ctx.redirect(
        "/signup?error=" +
          encodeURIComponent("Username must be 3 to 30 lowercase letters, numbers, hyphens, or underscores."),
      );
    }
    if (password.length < 8) {
      return ctx.redirect("/signup?error=" + encodeURIComponent("Password must be at least 8 characters."));
    }
    if (findUserByUsername(ctx.state.db, username)) {
      return ctx.redirect("/signup?error=" + encodeURIComponent("That username is already taken."));
    }

    const hash = await hashPassword(password);
    const user = createUser(ctx.state.db, username, hash, displayName || username);
    await signIn(ctx, String(user.id));
    return ctx.redirect("/");
  });

  app.post("/logout", async (ctx) => {
    await signOut(ctx);
    return ctx.redirect("/");
  });
}
