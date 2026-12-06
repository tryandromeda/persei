// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.


import { open, readDirSync, readFile, SeekMode, stat, type FileInfo } from "andromeda:fs";
import { getMimeType } from "./mime.ts";
import type { Middleware, State } from "./types.ts";

export interface StaticOptions {
  /** Directory to serve files from, relative to the process cwd (or absolute). */
  root: string;
  /** URL prefix files are served under. Defaults to "/". */
  prefix?: string;
  /** File served for a directory-like request. Defaults to "index.html". */
  index?: string;
  /** When set, adds a `Cache-Control: public, max-age=<n>` header. */
  maxAgeSeconds?: number;
  /** Render an HTML directory listing when a directory has no index file. */
  directoryListing?: boolean;
}

/** Resolve `.` and `..` segments. Returns `null` if the path climbs above the root. */
function normalizeRelativePath(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (out.length === 0) return null;
      out.pop();
      continue;
    }
    out.push(part);
  }
  return out.join("/");
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function parseByteRange(
  header: string,
  totalSize: number,
): { start: number; end: number } | "unsatisfiable" | null {
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith("bytes=")) return null;
  const spec = trimmed.slice(6).split(",")[0]?.trim() ?? "";
  const dash = spec.indexOf("-");
  if (dash < 0) return "unsatisfiable";

  const startStr = spec.slice(0, dash).trim();
  const endStr = spec.slice(dash + 1).trim();

  if (totalSize === 0) return "unsatisfiable";

  let start: number;
  let end: number;

  if (startStr === "") {
    const suffix = Number(endStr);
    if (!Number.isInteger(suffix) || suffix <= 0) return "unsatisfiable";
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number(startStr);
    end = endStr === "" ? totalSize - 1 : Number(endStr);
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      start >= totalSize ||
      end < start
    ) {
      return "unsatisfiable";
    }
    end = Math.min(end, totalSize - 1);
  }

  return { start, end };
}

async function readFileRange(
  path: string,
  start: number,
  length: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const file = await open(path, { read: true });
  try {
    if (start > 0) {
      await file.seek(start, SeekMode.Start);
    }
    const out = new Uint8Array(length);
    let offset = 0;
    while (offset < length) {
      const n = await file.read(out.subarray(offset));
      if (n === null || n === 0) break;
      offset += n;
    }
    return offset === length ? out : out.subarray(0, offset);
  } finally {
    file.close();
  }
}

async function renderDirectoryHtml(
  dirPath: string,
  urlPath: string,
): Promise<string> {
  const entries = readDirSync(dirPath).sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const base = urlPath.endsWith("/") ? urlPath : `${urlPath}/`;
  const rows: string[] = [];

  if (base !== "/") {
    rows.push(`<li><a href="../">../</a></li>`);
  }

  for (const entry of entries) {
    const suffix = entry.isDirectory ? "/" : "";
    const href = `${encodeURIComponent(entry.name)}${suffix}`;
    const label = `${escapeHtml(entry.name)}${suffix}`;
    let sizeText = "";
    if (entry.isFile) {
      try {
        const info = await stat(`${dirPath}/${entry.name}`);
        sizeText = ` <span style="color:#888">(${info.size} B)</span>`;
      } catch {
        // Ignore stat failures on transient entries.
      }
    }
    rows.push(`<li><a href="${href}">${label}</a>${sizeText}</li>`);
  }

  const title = escapeHtml(base);
  return `<!doctype html>
<html lang="en">
<head><meta charset="utf-8" /><title>Index of ${title}</title></head>
<body style="font:15px/1.6 system-ui,sans-serif;max-width:48rem;margin:2rem auto;padding:0 1rem">
  <h1>Index of ${title}</h1>
  <ul>${rows.join("\n")}</ul>
</body>
</html>`;
}

/** Serve static files from `root`, supporting byte ranges and optional directory listings. */
export function serveStatic<S extends object = State>(options: StaticOptions | string): Middleware<S> {
  const opts: StaticOptions = typeof options === "string" ? { root: options } : options;
  const root = opts.root.replace(/\/+$/, "");
  const prefix = (opts.prefix ?? "/").replace(/\/+$/, "");
  const index = opts.index ?? "index.html";

  return async (ctx, next) => {
    if (ctx.method !== "GET" && ctx.method !== "HEAD") return next();

    const pathname = decodeURIComponent(ctx.path);
    if (prefix !== "" && pathname !== prefix && !pathname.startsWith(`${prefix}/`)) {
      return next();
    }

    const rel = prefix === "" ? pathname : pathname.slice(prefix.length);
    const safeRel = normalizeRelativePath(rel);
    if (safeRel === null) return next();

    let fullPath = safeRel === "" ? root : `${root}/${safeRel}`;
    let info: FileInfo;
    try {
      info = await stat(fullPath);
    } catch {
      return next();
    }

    if (info.isDirectory) {
      const indexPath = `${fullPath}/${index}`;
      try {
        const indexInfo = await stat(indexPath);
        if (indexInfo.isFile) {
          fullPath = indexPath;
          info = indexInfo;
        }
      } catch {
        if (opts.directoryListing) {
          const html = await renderDirectoryHtml(fullPath, pathname);
          ctx.response = new Response(ctx.method === "HEAD" ? null : html, {
            status: 200,
            headers: { "content-type": "text/html; charset=utf-8" },
          });
          return;
        }
        return next();
      }
    }

    if (!info.isFile) return next();

    const headers = new Headers({
      "content-type": getMimeType(fullPath),
      "accept-ranges": "bytes",
    });
    if (opts.maxAgeSeconds !== undefined) {
      headers.set("cache-control", `public, max-age=${opts.maxAgeSeconds}`);
    }

    const rangeHeader = ctx.req.headers.get("range");
    if (rangeHeader) {
      const parsed = parseByteRange(rangeHeader, info.size);
      if (parsed === "unsatisfiable") {
        headers.set("content-range", `bytes */${info.size}`);
        ctx.response = new Response(null, { status: 416, headers });
        return;
      }
      if (parsed !== null) {
        const length = parsed.end - parsed.start + 1;
        headers.set("content-range", `bytes ${parsed.start}-${parsed.end}/${info.size}`);
        headers.set("content-length", String(length));
        const slice = ctx.method === "HEAD" ? null : await readFileRange(fullPath, parsed.start, length);
        ctx.response = new Response(slice, { status: 206, headers });
        return;
      }
    }

    headers.set("content-length", String(info.size));
    if (ctx.method === "HEAD") {
      ctx.response = new Response(null, { status: 200, headers });
      return;
    }

    const bytes = await readFile(fullPath);
    ctx.response = new Response(new Uint8Array(bytes), { status: 200, headers });
  };
}
