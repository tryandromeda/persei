// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Context } from "@list-app/context.ts";
import { hydrationScriptSrc, preactImportMapJson, PwaManifest, renderToString } from "persei";
import { Icon } from "@list-app/icons.ts";
import { avatarHtml } from "./avatar.ts";
import type { User } from "./db.ts";

type NavUser = Pick<User, "username">;

/** Notifications icon button with an unread count. */
export function NotificationBell({ unread }: { unread: number }) {
  // Capped so the badge never outgrows the button.
  const label = unread > 99 ? "99+" : String(unread);
  const title = unread > 0 ?
    `${unread} unread notification${unread === 1 ? "" : "s"}` :
    "Notifications";

  return (
    <a
      className={unread > 0 ?
        "icon-button notif-bell has-unread" :
        "icon-button notif-bell"}
      href="/notifications"
      title={title}
    >
      <Icon name="bell" />
      {unread > 0 ? <span className="notif-badge">{label}</span> : null}
    </a>
  );
}

export interface PageMeta {
  description?: string;
  canonicalPath?: string;
  type?: "website" | "article";
  noIndex?: boolean;
}

const DEFAULT_DESCRIPTION =
  "Discover, fork, and collaboratively curate lists.";

function absoluteUrl(pageUrl: URL, path: string): string {
  return new URL(path, pageUrl.origin).href;
}

/** Build the browser-facing URL when the app is behind Fly's HTTPS proxy. */
export function publicPageUrl(ctx: Context): URL {
  const forwardedHost = ctx.req.headers.get("x-forwarded-host")?.split(",")[0]
    ?.trim();
  const host = forwardedHost || ctx.req.headers.get("host");
  if (!host) return ctx.url;
  const forwardedProto = ctx.req.headers.get("x-forwarded-proto")?.split(",")[0]
    ?.trim();
  const protocol = forwardedProto || ctx.url.protocol.replace(":", "") ||
    "https";
  return new URL(`${protocol}://${host}${ctx.url.pathname}${ctx.url.search}`);
}

function DocumentHead(
  { title, url, meta = {} }: { title: string; url: URL; meta?: PageMeta; },
) {
  const documentTitle = title === "Home" ?
    "Lists | Forkable lists, ranked together" :
    `${title} | Lists`;
  const description = meta.description?.trim() || DEFAULT_DESCRIPTION;
  const canonical = absoluteUrl(url, meta.canonicalPath ?? url.pathname);

  return (
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>{documentTitle}</title>
      <meta name="description" content={description} />
      {meta.noIndex ? <meta name="robots" content="noindex, nofollow" /> : null}
      <link rel="canonical" href={canonical} />
      <meta property="og:site_name" content="Lists" />
      <meta property="og:type" content={meta.type ?? "website"} />
      <meta property="og:title" content={documentTitle} />
      <meta property="og:description" content={description} />
      <meta property="og:url" content={canonical} />
      {/* One generic card: per-list images took ~40s each on Fly's CPU. */}
      <meta property="og:image" content={absoluteUrl(url, "/public/og-default.png")} />
      <meta property="og:image:width" content="1200" />
      <meta property="og:image:height" content="630" />
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:image" content={absoluteUrl(url, "/public/og-default.png")} />
      <meta name="twitter:title" content={documentTitle} />
      <meta name="twitter:description" content={description} />
      <link rel="stylesheet" href="/public/style.css" />
      <script
        type="importmap"
        dangerouslySetInnerHTML={{ __html: preactImportMapJson(undefined, {
          "lucide-preact": "https://esm.sh/lucide-preact@0.460.0?deps=preact@10.29.8",
        }) }}
      />
      {/* Installable app. The service worker is registered by /public/pwa.js. */}
      <PwaManifest
        title="Lists"
        themeColor="#050506"
        icon="/public/icons/apple-touch-icon.png"
        registerPath={false}
      />
      <link rel="icon" type="image/png" sizes="192x192" href="/public/icons/icon-192.png" />
    </head>
  );
}

export function Nav(
  { user, unread = 0, searchQuery }: {
    user: NavUser | null;
    unread?: number;
    searchQuery?: string;
  },
) {
  return (
    <header className="feed-topbar">
      <a className="brand" href="/" title="Home">
        <Icon name="list-bullets" /> <span className="brand-text">Lists</span>
      </a>
      <form method="GET" action="/" className="feed-search">
        <Icon name="magnifying-glass" />
        <input
          type="text"
          name="q"
          placeholder="Search lists, owners…"
          value={searchQuery || undefined}
        />
      </form>
      <nav className="feed-topbar-right" aria-label="Account">
        {user ?
          (
            <>
              <a className="icon-button" href="/lists" title="My lists" aria-label="My lists">
                <Icon name="plus" />
              </a>
              <NotificationBell unread={unread} />
              <a className="icon-button" href="/settings" title="Settings" aria-label="Settings">
                <Icon name="gear" />
              </a>
              <a
                className="avatar"
                href={`/u/${encodeURIComponent(user.username)}`}
                title={user.username}
                aria-label={`Your profile (${user.username})`}
                dangerouslySetInnerHTML={{ __html: avatarHtml(user.username, 26) }}
              >
              </a>
              <form method="POST" action="/logout" className="inline-form">
                <button type="submit" className="icon-button" title="Log out" aria-label="Log out">
                  <Icon name="sign-out" />
                </button>
              </form>
            </>
          ) :
          (
            <>
              <a href="/login">
                <Icon name="sign-in" /> Log in
              </a>
              <a className="button" href="/signup">Sign up</a>
            </>
          )}
      </nav>
    </header>
  );
}

/** Standard page shell: head, nav and container. */
export function Page(
  { title, user, url, meta, unread = 0, children }: {
    title: string;
    user: NavUser | null;
    url: URL;
    meta?: PageMeta;
    /** Unread notification count for the bell. */
    unread?: number;
    children: unknown;
  },
) {
  return (
    <Shell title={title} url={url} meta={meta}>
      <Nav user={user} unread={unread} />
      <main className="container">{children}</main>
    </Shell>
  );
}

/** Head and scripts only, for pages with their own top bar. */
export function Shell(
  { title, url, meta, children }: {
    title: string;
    url: URL;
    meta?: PageMeta;
    children: unknown;
  },
) {
  return (
    <html lang="en">
      <DocumentHead title={title} url={url} meta={meta} />
      <body>
        {children}
        <script type="module" src={hydrationScriptSrc()}></script>
        {/* Outside-click / Escape / edge handling for <details class="dropdown">. */}
        <script src="/public/dropdowns.js" defer></script>
        <script src="/public/pwa.js" defer></script>
      </body>
    </html>
  );
}

/** Prev/next control for a paged listing. Rewrites only `page` in the current URL. */
export function Pagination(
  { url, page: current, totalPages, total, unit = "results" }: {
    url: URL;
    page: number;
    totalPages: number;
    total: number;
    unit?: string;
  },
) {
  if (totalPages <= 1) return null;

  const href = (target: number) => {
    const next = new URL(url.href);
    // Page 1 is the bare URL, no `?page=1`.
    if (target <= 1) next.searchParams.delete("page");
    else next.searchParams.set("page", String(target));
    return `${next.pathname}${next.search}`;
  };

  return (
    <nav className="pagination" aria-label="Pagination">
      {current > 1 ?
        <a href={href(current - 1)}>← Newer</a> :
        <span className="pagination-disabled">← Newer</span>}
      <span className="pagination-status">
        Page {current} of {totalPages} · {total.toLocaleString()} {unit}
      </span>
      {current < totalPages ?
        <a href={href(current + 1)}>Older →</a> :
        <span className="pagination-disabled">Older →</span>}
    </nav>
  );
}

/** Wraps a full-document vnode for `ctx.jsx()`. */
export function page(ctx: Context, vnode: unknown): Response {
  return ctx.html(`<!DOCTYPE html>${renderToString(vnode)}`);
}
