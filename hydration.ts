// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Serves the inline Preact island boot script and import map helper with no extra JS files.

import type { AssetManifest } from "./assets.ts";
import type { Middleware, State } from "./types.ts";

export const PREACT_BASE_URL = "https://esm.sh/preact@10.29.8";
export const LUCIDE_PREACT_URL = "https://esm.sh/lucide-preact@0.460.0?deps=preact@10.29.8";

const HYDRATE_BOOT_JS = `import { h, hydrate } from "${PREACT_BASE_URL}";
for (const el of document.querySelectorAll("[data-island-src]")) {
  const src = el.getAttribute("data-island-src");
  const props = JSON.parse(el.getAttribute("data-props") || "{}");
  import(src).then((m) => hydrate(h(m.default, props), el));
}
`;

// Inline fallbacks for islands bundled without @jsxImportSource preact.
const LEGACY_JSX_RUNTIME_JS =
  `export { Fragment, jsx, jsxs } from "${PREACT_BASE_URL}/jsx-runtime";\n`;
const LEGACY_CLIENT_RUNTIME_JS =
  `export { createContext, Fragment, h, hydrate } from "${PREACT_BASE_URL}";\n` +
  `export { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "${PREACT_BASE_URL}/hooks";\n`;

export interface HydrationRuntimeOptions {
  /** URL path of the boot script. Defaults to "/_andromeda/hydrate-boot.js". */
  bootScriptPath?: string;
  manifest?: AssetManifest;
}

/** Middleware serving the Preact island boot script. */
export function hydrationRuntime<S extends object = State>(options: HydrationRuntimeOptions = {}): Middleware<S> {
  const bootScriptPath = options.bootScriptPath ?? "/_andromeda/hydrate-boot.js";
  const runtime = options.manifest?.runtime;

  return (ctx, next) => {
    if (ctx.method !== "GET" && ctx.method !== "HEAD") return next();

    const respondJs = (source: string) => {
      ctx.response = new Response(ctx.method === "HEAD" ? null : source, {
        headers: { "content-type": "text/javascript; charset=utf-8" },
      });
    };

    if (ctx.path === bootScriptPath) {
      if (runtime) { ctx.redirect(runtime.boot); return; }
      respondJs(HYDRATE_BOOT_JS);
      return;
    }
    if (ctx.path === "/_andromeda/jsx/jsx-runtime") {
      respondJs(runtime ? `export * from ${JSON.stringify(runtime.jsxRuntime)};` : LEGACY_JSX_RUNTIME_JS);
      return;
    }
    if (ctx.path === "/framework/client-runtime.js") {
      respondJs(runtime
        ? `export * from ${JSON.stringify(runtime.preact)};\nexport * from ${JSON.stringify(runtime.hooks)};`
        : LEGACY_CLIENT_RUNTIME_JS);
      return;
    }

    return next();
  };
}

/** Browser import map for the Preact modules used by islands. */
export function preactImportMapJson(manifest?: AssetManifest, extraImports?: Record<string, string>): string {
  return JSON.stringify({
    imports: {
      ...(manifest ? {
        preact: manifest.runtime.preact,
        "preact/hooks": manifest.runtime.hooks,
        "preact/jsx-runtime": manifest.runtime.jsxRuntime,
      } : {
        preact: PREACT_BASE_URL,
        "preact/": `${PREACT_BASE_URL}/`,
      }),
      "lucide-preact": LUCIDE_PREACT_URL,
      ...extraImports,
    },
  });
}

export function preactImportMap(manifest?: AssetManifest, extraImports?: Record<string, string>): string {
  return `<script type="importmap">${preactImportMapJson(manifest, extraImports)}</script>`;
}

/** Boot script path for `<script type="module" src=...>`. */
export function hydrationScriptSrc(source: string | AssetManifest = "/_andromeda/hydrate-boot.js"): string {
  return typeof source === "string" ? source : source.runtime.boot;
}

/** Inline boot `<script>` tag for pages built as HTML strings. */
export function hydrationScriptTag(source: string | AssetManifest = "/_andromeda/hydrate-boot.js"): string {
  const path = hydrationScriptSrc(source).replaceAll("&", "&amp;").replaceAll('"', "&quot;");
  return `<script type="module" src="${path}"></script>`;
}
