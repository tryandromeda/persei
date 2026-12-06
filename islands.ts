// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Island discovery and native browser asset builds.

import { Command } from "andromeda:command";
import { existsSync, readDirSync } from "andromeda:fs";
import { cwd, execPath } from "andromeda:process";
import { loadAssetManifest } from "./assets.ts";
import type { AssetManifest } from "./assets.ts";
import { island } from "./jsx.ts";

const ISLAND_FILE = /^(.+)\.(tsx?|jsx?)$/;

export interface DefineIslandsOptions {
  /** URL prefix islands are served from. Defaults to "/public/islands". */
  srcPrefix?: string;
  manifest?: AssetManifest;
}

/**
 * Wrap each default export in `dir` (non-recursive) with `island()`.
 * `src` is `${srcPrefix}/${name}.js`, matching what `andromeda bundle <dir> <out>` writes.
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
}

/** Build once in the main process before serve workers load the manifest. */
export async function buildIslands(dir: string, options: BuildIslandsOptions): Promise<AssetManifest> {
  const manifestPath = `${options.outDir}/manifest.json`;
  const workerName = (globalThis as { name?: string }).name;
  const isServeWorker = typeof workerName === "string" && workerName.startsWith("serve-worker-");
  if (!isServeWorker) {
    const result = await new Command(execPath(), {
      args: [
        "bundle", dir, options.outDir, "--production", "--public-path", options.publicPath ?? "/assets",
        "--entry", `persei/boot=${new URL("./browser/boot.ts", import.meta.url).href}`,
        "--entry", "persei/preact=preact",
        "--entry", "persei/hooks=preact/hooks",
        "--entry", "persei/jsxRuntime=preact/jsx-runtime",
      ],
    }).output();
    if (!result.success) {
      const output = result.stderr || result.stdout;
      if (output.includes("unrecognized subcommand 'bundle'") && existsSync(manifestPath)) {
        return loadAssetManifest(manifestPath);
      }
      throw new Error(`Island build failed\n${output}`);
    }
  }
  return loadAssetManifest(manifestPath);
}
