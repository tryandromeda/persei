// Username-only demo sign-in routes for Andromeda Cantina.

import { signIn, signOut } from "persei";
import type { App } from "persei";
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
      title: "Pick a username",
      user: null,
      children: (
        <section class="auth-card">
          <h1>Enter the Cantina</h1>
          <p class="muted">Pick any username to sign in and start hosting snippets. No password required.</p>
          {error ? <p class="alert-error">{error}</p> : null}
          <form method="POST" action="/login" class="stack-form">
            {next ? <input type="hidden" name="next" value={next} /> : null}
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
            <button type="submit" class="btn-primary btn-full">Continue</button>
          </form>
        </section>
      ),
    });
  });

  app.post("/login", async (ctx) => {
    const form = await ctx.req.formData();
    const username = normalizeUsername(String(form.get("username") ?? ""));
    const next = String(form.get("next") ?? "");

    if (!USERNAME_RE.test(username)) {
      return ctx.redirect(
        "/login?error=" +
          encodeURIComponent("Username must be 3 to 30 lowercase letters, numbers, hyphens, or underscores."),
      );
    }

    const user =
      findUserByUsername(ctx.state.db, username) ??
      createUser(ctx.state.db, username, "passwordless", username);

    await signIn(ctx, String(user.id));
    const safeNext = next.startsWith("/") && !next.startsWith("//") ? next : "/";
    return ctx.redirect(safeNext);
  });

  app.get("/signup", (ctx) => ctx.redirect("/login"));

  app.post("/logout", async (ctx) => {
    await signOut(ctx);
    return ctx.redirect("/");
  });
}
