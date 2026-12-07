// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { Layers, Plus } from "lucide-preact";
import type { ComponentChildren } from "preact";
import { hydrationScriptSrc, preactImportMapJson, PwaManifest, renderToString } from "persei";
import type { CanvasContext } from "./context.ts";

interface PageOptions {
  title: string;
  description?: string;
  ogImage?: string;
  hydrate?: boolean;
  fullWidth?: boolean;
}

export function renderPage(
  ctx: CanvasContext,
  options: PageOptions,
  children: ComponentChildren,
): Response {
  const { title, description, ogImage, hydrate = false, fullWidth = false } = options;
  const manifest = ctx.state.manifest;
  const fullTitle = title === "PixelApp" ? "PixelApp" : `${title} | PixelApp`;
  const desc = description ?? "Collaborative pixel canvas built on Persei and Andromeda.";

  const html = "<!DOCTYPE html>" + renderToString(
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{fullTitle}</title>
        <meta name="description" content={desc} />
        <meta property="og:title" content={fullTitle} />
        <meta property="og:description" content={desc} />
        {ogImage ? <meta property="og:image" content={ogImage} /> : null}
        <PwaManifest title="PixelApp" themeColor="#040505" />
        <link rel="stylesheet" href="/public/style.css" />
        <script
          type="importmap"
          dangerouslySetInnerHTML={{ __html: preactImportMapJson(manifest) }}
        />
      </head>
      <body className={fullWidth ? "is-studio" : undefined}>
        <header className="nyx-header">
          <a href="/" className="nyx-brand">
            <span className="nyx-brand-icon" aria-hidden="true">
              <Layers size={16} strokeWidth={2} />
            </span>
            <span className="nyx-brand-name">PixelApp</span>
            <span className="nyx-badge">Persei</span>
          </a>
          <nav className="nyx-nav">
            <a href="/" className="nyx-nav-link">Boards</a>
            <a href="/#new-board" className="nyx-btn nyx-btn-accent">
              <Plus size={14} strokeWidth={2.2} />
              <span>New Board</span>
            </a>
          </nav>
        </header>
        <main className={fullWidth ? "nyx-main nyx-main-studio" : "nyx-main"}>
          {children}
        </main>
        {hydrate
          ? <script type="module" src={hydrationScriptSrc(manifest)} />
          : null}
      </body>
    </html>,
  );

  return ctx.html(html);
}
