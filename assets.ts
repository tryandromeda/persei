// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { readTextFileSync } from "andromeda:fs";

export interface AssetManifest {
  version: 1;
  islands: Record<string, string>;
  runtime: { boot: string; preact: string; hooks: string; jsxRuntime: string };
}

export function parseAssetManifest(source: string): AssetManifest {
  let value = JSON.parse(source);
  if (value?.version === 1 && value.entries && typeof value.entries === "object" && !Array.isArray(value.entries)) {
    const entries = value.entries;
    value = {
      version: 1,
      islands: Object.fromEntries(Object.entries(entries).filter(([name]) => !name.startsWith("persei/"))),
      runtime: {
        boot: entries["persei/boot"],
        preact: entries["persei/preact"],
        hooks: entries["persei/hooks"],
        jsxRuntime: entries["persei/jsxRuntime"],
      },
    };
  }
  const validPath = (path: unknown) =>
    typeof path === "string" && (
      (path.startsWith("/") && !path.startsWith("//")
        && !/[\\?#%\s]/.test(path) && !path.split("/").some((part) => part === ".." || part === ".")) ||
      path.startsWith("https://")
    );
  if (!value || value.version !== 1 || !value.islands || typeof value.islands !== "object"
    || Array.isArray(value.islands) || !Object.values(value.islands).every(validPath)
    || !value.runtime || !["boot", "preact", "hooks", "jsxRuntime"].every((key) => validPath(value.runtime[key]))) {
    throw new TypeError("Invalid framework asset manifest");
  }
  return value as AssetManifest;
}

export function loadAssetManifest(path: string): AssetManifest {
  return parseAssetManifest(readTextFileSync(path));
}
