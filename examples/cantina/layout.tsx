// Shared Andromeda-themed layout and navigation for Andromeda Cantina.

import { hydrationScriptSrc, preactImportMapJson, renderToString } from "persei";
import { Code2, KeyRound, LogOut, Play, Plus, Terminal } from "lucide-preact";
import { avatarHtml } from "./avatar.ts";
import type { Context } from "./context.ts";
import type { User } from "./db.ts";
import { profilePath } from "./helpers.ts";

export interface PageProps {
  title: string;
  user: User | null;
  activeNav?: "explore" | "playground" | "new" | "env" | "profile";
  wide?: boolean;
  children?: unknown;
}

export function Layout({ title, user, activeNav, wide, children }: PageProps) {
  const fullTitle = title === "Andromeda Cantina" ? title : `${title} | Andromeda Cantina`;
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{fullTitle}</title>
        <meta
          name="description"
          content="Host and run single-file Andromeda TypeScript snippets and HTTP endpoints."
        />
        <link rel="icon" href="/public/logo.svg" type="image/svg+xml" />
        <link rel="stylesheet" href="/public/style.css" />
        <script
          type="importmap"
          dangerouslySetInnerHTML={{
            __html: preactImportMapJson(undefined, {
              "lucide-preact": "https://esm.sh/lucide-preact@0.460.0?deps=preact@10.29.8",
            }),
          }}
        />
      </head>
      <body>
        <header class="site-header">
          <div class="header-inner">
            <a class="brand" href="/">
              <span>Andromeda Cantina</span>
            </a>
            <nav aria-label="Main">
              <a href="/" class={activeNav === "explore" ? "active" : undefined}>
                <Terminal size={14} /> Explore
              </a>
              <a href="/playground" class={activeNav === "playground" ? "active" : undefined}>
                <Play size={14} /> Playground
              </a>
              <a href="/new" class={activeNav === "new" ? "active" : undefined}>
                <Plus size={14} /> New
              </a>
              {user ? (
                <>
                  <a href="/settings/env" class={activeNav === "env" ? "active" : undefined}>
                    <KeyRound size={14} /> Env
                  </a>
                  <a
                    href={profilePath(user.username)}
                    class={activeNav === "profile" ? "nav-profile active" : "nav-profile"}
                  >
                    <span
                      class="avatar avatar-sm"
                      dangerouslySetInnerHTML={{ __html: avatarHtml(user.username, 22) }}
                    />
                    <span>@{user.username}</span>
                  </a>
                  <form method="POST" action="/logout" class="inline-form">
                    <button type="submit" class="nav-btn" title="Sign out">
                      <LogOut size={14} />
                    </button>
                  </form>
                </>
              ) : (
                <>
                  <a href="/login">Sign in</a>
                  <a href="/signup" class="btn-primary-sm">Sign up</a>
                </>
              )}
            </nav>
          </div>
        </header>
        <main id="main" class={wide ? "page page-wide" : "page"}>
          {children}
        </main>
        <footer class="site-footer">
          <div class="footer-inner">
            <span class="footer-brand">
              <Code2 size={14} /> Andromeda Cantina
            </span>
            <span class="footer-links">
              <a href="https://tryandromeda.dev" target="_blank" rel="noreferrer">Andromeda</a>
              <a href="https://tryandromeda.dev/docs/ecosystem/persei" target="_blank" rel="noreferrer">
                Powered by Persei
              </a>
            </span>
          </div>
        </footer>
        <script type="module" src={hydrationScriptSrc()} />
      </body>
    </html>
  );
}

export function renderPage(ctx: Context, props: PageProps, status = 200): Response {
  const html = "<!doctype html>\n" + renderToString(<Layout {...props} />);
  return ctx.html(html, { status });
}
