// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Island discovery and TypeScript browser asset generation.

import { existsSync, mkdirSync, readDirSync, readTextFileSync, writeTextFileSync } from "andromeda:fs";
import { cwd } from "andromeda:process";
import { loadAssetManifest } from "./assets.ts";
import type { AssetManifest } from "./assets.ts";
import { PREACT_BASE_URL } from "./hydration.ts";
import { island } from "./jsx.ts";

const ISLAND_FILE = /^(.+)\.(tsx?|jsx?)$/;
const TYPESCRIPT_URL = "https://esm.sh/typescript@5.9.3?target=es2022";
const EMITTER_ID = `${TYPESCRIPT_URL}-es2022-esnext-react-jsx`;

const BOOT_JS = `import { h, hydrate } from "preact";

for (const element of document.querySelectorAll("[data-island-src]")) {
  const source = element.getAttribute("data-island-src");
  if (!source) continue;
  const props = JSON.parse(element.getAttribute("data-props") || "{}");
  import(source)
    .then((module) => hydrate(h(module.default, props), element))
    .catch((error) => console.error("Island hydration failed", source, error));
}
`;

export interface DefineIslandsOptions {
  /** URL prefix islands are served from. Defaults to "/public/islands". */
  srcPrefix?: string;
  manifest?: AssetManifest;
}

/**
 * Wrap each default export in `dir` (non-recursive) with `island()`.
 */
export async function defineIslands(
  dir: string,
  options: DefineIslandsOptions = {},
): Promise<Record<string, (props: Record<string, unknown>) => unknown>> {
  const srcPrefix = options.srcPrefix ?? "/public/islands";
  const absDir = dir.startsWith("/") ? dir : `${cwd()}/${dir}`;

  const result: Record<string, (props: Record<string, unknown>) => unknown> = Object.create(null);

  for (const entry of readDirSync(absDir)) {
    if (!entry.isFile || entry.name.endsWith(".d.ts")) continue;
    const match = entry.name.match(ISLAND_FILE);
    if (!match) continue;
    const name = match[1];

    if (Object.hasOwn(result, name)) throw new Error(`Duplicate island ${name}`);
    const src = options.manifest ? options.manifest.islands[name] : `${srcPrefix}/${name}.js`;
    if (!src) throw new Error(`Island ${name} is missing from the asset manifest`);

    const path = `${absDir}/${entry.name}`;
    const specifier = `file://${path.split("/").map(encodeURIComponent).join("/")}`;
    let mod: { default?: (props: Record<string, unknown>) => unknown };
    try {
      mod = (await import(specifier)) as typeof mod;
    } catch (err) {
      throw new Error(`Failed to import island ${absDir}/${entry.name}`, { cause: err });
    }
    if (!mod.default) continue;

    result[name] = island(mod.default, { src });
  }

  return result;
}

export interface BuildIslandsOptions {
  outDir: string;
  publicPath?: string;
  jsxImportSource?: string;
}

async function transpileIsland(source: string, filename: string, jsxImportSource: string): Promise<string> {
  const { default: ts } = await import(TYPESCRIPT_URL);
  const result = ts.transpileModule(source, {
    fileName: filename,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.ReactJSX,
      jsxImportSource,
    },
    reportDiagnostics: true,
  });
  const errors = (result.diagnostics ?? []).filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
  if (errors.length) {
    const messages = errors.map((diagnostic) => {
      const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
      if (diagnostic.file && diagnostic.start !== undefined) {
        const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
        return `${filename}:${position.line + 1}:${position.character + 1} ${message}`;
      }
      return `${filename} ${message}`;
    });
    throw new Error(`Island compilation failed\n${messages.join("\n")}`);
  }
  return result.outputText;
}

async function shortHash(content: string): Promise<string> {
  const bytes = new TextEncoder().encode(content);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  let hex = "";
  for (let i = 0; i < 8; i++) {
    hex += digest[i].toString(16).padStart(2, "0");
  }
  return hex;
}

/** Emit content-hashed browser ES modules and write manifest.json. */
export async function buildIslands(dir: string, options: BuildIslandsOptions): Promise<AssetManifest> {
  const absDir = dir.startsWith("/") ? dir : `${cwd()}/${dir}`;
  const absOutDir = options.outDir.startsWith("/") ? options.outDir : `${cwd()}/${options.outDir}`;
  const publicPrefix = (options.publicPath ?? "/assets").replace(/\/+$/, "");
  const manifestPath = `${absOutDir}/manifest.json`;

  const workerName = (globalThis as { name?: string }).name;
  const isServeWorker = typeof workerName === "string" && workerName.startsWith("serve-worker-");
  if (isServeWorker) {
    return loadAssetManifest(manifestPath);
  }

  mkdirSync(absOutDir, { recursive: true });

  const cachePath = `${absOutDir}/.island-cache.json`;
  let prevCache: Record<string, { sourceHash: string; filename: string }> = {};
  if (existsSync(cachePath)) {
    try {
      prevCache = JSON.parse(readTextFileSync(cachePath));
    } catch {
      prevCache = {};
    }
  }
  const nextCache: Record<string, { sourceHash: string; filename: string }> = {};

  const jsxImportSource = options.jsxImportSource ?? "preact";

  const islands: Record<string, string> = {};
  for (const entry of readDirSync(absDir)) {
    if (!entry.isFile || entry.name.endsWith(".d.ts")) continue;
    const match = entry.name.match(ISLAND_FILE);
    if (!match) continue;
    const name = match[1];
    if (Object.hasOwn(islands, name)) throw new Error(`Duplicate island ${name}`);

    const sourcePath = `${absDir}/${entry.name}`;
    const source = readTextFileSync(sourcePath);
    const sourceHash = await shortHash(`${EMITTER_ID}\0${entry.name}\0${jsxImportSource}\0${source}`);
    const cached = prevCache[name];
    if (cached && cached.sourceHash === sourceHash && existsSync(`${absOutDir}/${cached.filename}`)) {
      islands[name] = `${publicPrefix}/${cached.filename}`;
      nextCache[name] = cached;
      continue;
    }

    const code = await transpileIsland(source, sourcePath, jsxImportSource);
    const hash = await shortHash(code);
    const filename = `${name}-${hash}.js`;
    writeTextFileSync(`${absOutDir}/${filename}`, code);
    islands[name] = `${publicPrefix}/${filename}`;
    nextCache[name] = { sourceHash, filename };
  }

  writeTextFileSync(cachePath, JSON.stringify(nextCache, null, 2));

  const bootHash = await shortHash(BOOT_JS);
  const bootFilename = `boot-${bootHash}.js`;
  writeTextFileSync(`${absOutDir}/${bootFilename}`, BOOT_JS);

  const manifest: AssetManifest = {
    version: 1,
    islands,
    runtime: {
      boot: `${publicPrefix}/${bootFilename}`,
      preact: PREACT_BASE_URL,
      hooks: `${PREACT_BASE_URL}/hooks`,
      jsxRuntime: `${PREACT_BASE_URL}/jsx-runtime`,
    },
  };
  writeTextFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return manifest;
}
