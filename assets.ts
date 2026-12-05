// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export interface AssetManifest {
  version: 1;
  islands: Record<string, string>;
  runtime: { boot: string; preact: string; hooks: string; jsxRuntime: string };
}

export function parseAssetManifest(source: string): AssetManifest {
  const value = JSON.parse(source);
  const validPath = (path: unknown) => typeof path === "string" && path.startsWith("/") && !path.startsWith("//")
    && !/[\\?#%\s]/.test(path) && !path.split("/").some((part) => part === ".." || part === ".");
  if (!value || value.version !== 1 || !value.islands || typeof value.islands !== "object"
    || Array.isArray(value.islands) || !Object.values(value.islands).every(validPath)
    || !value.runtime || !["boot", "preact", "hooks", "jsxRuntime"].every((key) => validPath(value.runtime[key]))) {
    throw new TypeError("Invalid framework asset manifest");
  }
  return value as AssetManifest;
}

export function loadAssetManifest(path: string): AssetManifest {
  return parseAssetManifest(Andromeda.readTextFileSync(path));
}
