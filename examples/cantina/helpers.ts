import type { Context } from "./context.ts";
import type { SnippetKind, SnippetVisibility } from "./db.ts";

export const USERNAME_RE = /^[a-z0-9](?:[a-z0-9_-]{1,28}[a-z0-9])?$/;
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9_-]{0,62}[a-z0-9])?$/;
export const ENV_KEY_RE = /^[A-Z_][A-Z0-9_]{0,63}$/;

export function normalizeUsername(raw: string): string {
  return raw.trim().toLowerCase().replace(/^@+/, "");
}

export function normalizeSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

export function isSnippetKind(value: unknown): value is SnippetKind {
  return value === "script" || value === "http";
}

export function isSnippetVisibility(value: unknown): value is SnippetVisibility {
  return value === "public" || value === "private";
}

export function requireUser(ctx: Context) {
  return ctx.state.user;
}

export function formatRelativeTime(iso: string): string {
  const ts = Date.parse(iso.endsWith("Z") ? iso : `${iso.replace(" ", "T")}Z`);
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  return `${Math.floor(months / 12)}y ago`;
}

export function snippetPath(username: string, slug: string): string {
  return `/@${username}/${slug}`;
}

export function endpointPath(username: string, slug: string): string {
  return `/x/@${username}/${slug}`;
}

export function rawSnippetPath(username: string, slug: string, jsx = false): string {
  return `/raw/@${username}/${slug}.${jsx ? "tsx" : "ts"}`;
}

export function profilePath(username: string): string {
  return `/@${username}`;
}

export function normalizeTags(raw: string): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\s]+/)) {
    const clean = part
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9-]/g, "")
      .slice(0, 24);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= 6) break;
  }
  return out.join(",");
}

export function parseTags(tags: string | null | undefined): string[] {
  if (!tags) return [];
  return tags
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

export interface SnippetConfig {
  jsx?: boolean;
  jsxImportSource?: string;
  imports?: Record<string, string>;
}

export const PREACT_IMPORTS: Record<string, string> = {
  "preact": "https://esm.sh/preact@10.29.8",
  "preact/": "https://esm.sh/preact@10.29.8/",
  "preact-render-to-string": "https://esm.sh/preact-render-to-string@6.5.13?deps=preact@10.29.8",
};

export function sanitizeSnippetConfig(raw: unknown): SnippetConfig {
  if (!raw || typeof raw !== "object") return {};
  const obj = raw as Record<string, unknown>;
  const jsx = Boolean(obj.jsx);
  const jsxImportSource = typeof obj.jsxImportSource === "string"
    ? obj.jsxImportSource.trim().slice(0, 80)
    : "";
  const imports: Record<string, string> = {};
  if (obj.imports && typeof obj.imports === "object") {
    let count = 0;
    for (const [k, v] of Object.entries(obj.imports as Record<string, unknown>)) {
      if (count >= 30) break;
      const key = k.trim();
      const val = String(v ?? "").trim();
      if (!key || !val) continue;
      if (!/^https?:\/\//i.test(val) && !val.startsWith("andromeda:")) continue;
      imports[key] = val;
      count++;
    }
  }
  const out: SnippetConfig = {};
  if (jsx) out.jsx = true;
  if (jsxImportSource) out.jsxImportSource = jsxImportSource;
  if (Object.keys(imports).length > 0) out.imports = imports;
  return out;
}

export function parseSnippetConfig(json: string | null | undefined): SnippetConfig {
  if (!json) return {};
  try {
    return sanitizeSnippetConfig(JSON.parse(json));
  } catch {
    return {};
  }
}

export interface SnippetTemplate {
  id: string;
  title: string;
  kind: SnippetKind;
  description: string;
  slug: string;
  tags: string;
  code: string;
  config?: SnippetConfig;
}

export const SNIPPET_TEMPLATES: SnippetTemplate[] = [
  {
    id: "hello-script",
    title: "Hello Script",
    kind: "script",
    slug: "hello-andromeda",
    tags: "starter,cli,json",
    description: "A quick TypeScript script that prints runtime info and JSON output.",
    code: `// Run any TypeScript snippet directly on Andromeda.
import { env, version } from "andromeda:process";

const greeting = env.get("GREETING") ?? "Hello from Andromeda Cantina";
const payload = {
  greeting,
  runtime: "Andromeda " + (typeof version === "string" ? version : version.andromeda),
  timestamp: new Date().toISOString(),
  randomId: crypto.randomUUID(),
};

console.log(greeting + "!");
console.log(JSON.stringify(payload, null, 2));
`,
  },
  {
    id: "http-json",
    title: "JSON HTTP API",
    kind: "http",
    slug: "json-api",
    tags: "api,http,json",
    description: "An HTTP endpoint that inspects the request and returns structured JSON.",
    code: `// Export a default fetch handler to serve a live HTTP endpoint.
export default async function (req: Request): Promise<Response> {
  const url = new URL(req.url);
  const name = url.searchParams.get("name") ?? "traveler";

  let body: unknown = null;
  if (req.method !== "GET" && req.method !== "HEAD") {
    const text = await req.text();
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = text;
    }
  }

  console.log(\`Handled \${req.method} \${url.pathname}\`);

  return Response.json({
    ok: true,
    message: \`Welcome to the Cantina, \${name}!\`,
    method: req.method,
    path: url.pathname,
    query: Object.fromEntries(url.searchParams.entries()),
    body,
    servedAt: new Date().toISOString(),
  });
}
`,
  },
  {
    id: "http-html",
    title: "HTML Page Endpoint",
    kind: "http",
    slug: "html-card",
    tags: "http,html,ui",
    description: "Serve a standalone HTML page directly from a single TypeScript file.",
    code: `// Return HTML directly from your hosted Andromeda endpoint.
export default function (req: Request): Response {
  const url = new URL(req.url);
  const title = url.searchParams.get("title") ?? "Andromeda Cantina";

  const html = \`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>\${title}</title>
  <style>
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background: #040505;
      color: #e6e6e6;
      font-family: ui-sans-serif, system-ui, sans-serif;
    }
    main {
      max-width: 480px;
      padding: 28px;
      background: #0e1115;
      border: 1px solid #3e4452;
      border-radius: 6px;
    }
    h1 { margin: 0 0 8px; font-size: 22px; }
    p { margin: 0; color: #abb2bf; line-height: 1.6; }
    code { color: #61afef; }
  </style>
</head>
<body>
  <main>
    <h1>\${title}</h1>
    <p>Rendered live by Andromeda at <code>\${new Date().toISOString()}</code>.</p>
  </main>
</body>
</html>\`;

  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
`,
  },
  {
    id: "preact-jsx",
    title: "Preact JSX Page",
    kind: "http",
    slug: "preact-page",
    tags: "preact,jsx,http,ssr",
    description: "Render a live HTML page with Preact JSX using built-in runtime settings and no andromeda.json.",
    config: {
      jsx: true,
      jsxImportSource: "preact",
      imports: PREACT_IMPORTS,
    },
    code: `// JSX and Preact import maps are configured in Settings (no andromeda.json needed).
import { render } from "preact-render-to-string";

function Card({ name, time }: { name: string; time: string }) {
  return (
    <main style="max-width:520px;margin:64px auto;padding:28px;background:#0e1115;border:1px solid #3e4452;border-radius:8px;font-family:system-ui,sans-serif;color:#e6e6e6">
      <h1 style="margin:0 0 8px;font-size:22px">Hello, {name}</h1>
      <p style="margin:0;color:#abb2bf;line-height:1.6">
        Server-rendered with Preact JSX on Andromeda at <code style="color:#61afef">{time}</code>.
      </p>
    </main>
  );
}

export default function (req: Request): Response {
  const url = new URL(req.url);
  const name = url.searchParams.get("name") ?? "Cantina";
  const html =
    "<!doctype html><html lang='en'><body style='margin:0;background:#040505'>" +
    render(<Card name={name} time={new Date().toISOString()} />) +
    "</body></html>";

  return new Response(html, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}
`,
  },
  {
    id: "crypto-hash",
    title: "Web Crypto Playground",
    kind: "script",
    slug: "web-crypto-demo",
    tags: "crypto,security",
    description: "Generate SHA-256 digests and HMAC signatures with built-in Web Crypto.",
    code: `// Uses Andromeda's built-in Web Crypto API.
const message = "May the Nova engine be with you";
const bytes = new TextEncoder().encode(message);
const digest = await crypto.subtle.digest("SHA-256", bytes);
const hex = Array.from(new Uint8Array(digest))
  .map((b) => b.toString(16).padStart(2, "0"))
  .join("");

console.log("Message:", message);
console.log("SHA-256:", hex);
`,
  },
];
