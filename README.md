# Persei

[![Discord Server](https://img.shields.io/discord/1264947585882259599.svg?logo=discord&style=flat-square)](https://discord.gg/tgjAnX2Ny3)

A TypeScript framework built on Andromeda's Web APIs, with routing, middleware, typed request state, validation, sessions, static files, file routes and server-rendered Preact islands. Server rendering uses pinned Preact modules. Production browser dependencies are vendored by the native Andromeda bundler.


## Quick start

Create an `andromeda.json` file in your application directory.

```json
{
  "runtime": { "jsx_import_source": "preact" },
  "imports": {
    "preact": "https://esm.sh/preact@10.29.8",
    "preact/": "https://esm.sh/preact@10.29.8/",
    "persei": "https://raw.githubusercontent.com/tryandromeda/persei/main/mod.ts",
    "persei/": "https://raw.githubusercontent.com/tryandromeda/persei/main/"
  }
}
```

Andromeda resolves `persei` to the entry module and `persei/` to individual modules such as `persei/adapters/sqlite.ts`. To pin a version, replace `main` in both URLs with the same published tag or commit hash.

Create `server.ts` next to `andromeda.json`.

```ts
import { App } from "persei";

interface State {
  user: { id: number } | null;
}

const app = new App<State>();
app.use((ctx, next) => {
  ctx.state.user = null;
  return next();
});
app.get("/users/:id", (ctx) => ctx.json({ id: ctx.params.id }));
app.listen({ port: 8080 });
```

Run the application with `andromeda run server.ts`. The following examples use the same import map.

`App<State>`, `Router<State>` and `Context<State>` share your state type. Manual route handlers infer named parameters and catch-all parameters from literal paths. Untyped applications can continue using the default state bag. State values must be initialized by your middleware.

Middleware receives `(ctx, next)`. Call `await next()` to continue, or return a `Response` to answer directly. Mount another router with `app.use("/api", router)`. `app.fetch(request)` handles an individual request without starting a server.

## Validation

Context provides `validatedJson(schema)`, `validatedForm(schema)` and `validatedQuery(schema)`. A schema supplies `parse(value)`, returning a typed value or a promise. It throws on invalid input. This works with a small application validator or an adapter for a schema library.

```ts
const nameSchema = {
  parse(value: unknown): { name: string } {
    const name = (value as { name?: unknown } | null)?.name;
    if (typeof name !== "string" || name.length === 0) {
      throw new Error("Name is required");
    }
    return { name };
  },
};

app.post("/users", async (ctx) => {
  const user = await ctx.validatedJson(nameSchema);
  return ctx.status(201).json(user);
});
```

Malformed JSON or form bodies return 400. Schema failures return 422 with `{ error: "Validation failed", issues: [{ path: [], message: "..." }] }`. Errors exposing an `issues` array preserve string or number path segments and messages. Repeated query or form fields become arrays, and uploaded form files remain `File` values. Use `validate(schema, value)` to validate other inputs.

## Sessions and request protection

```ts
import { App, bodyLimit, csrf, session } from "persei";
import { SqliteSessionStore } from "persei/adapters/sqlite.ts";

const app = new App();
const db = new DatabaseSync("app.sqlite");
app.use(bodyLimit(1024 * 1024));
app.use(csrf({ allowedOrigins: ["https://app.example.com"] }));
app.use(session({
  secret: [env.get("SESSION_SECRET")!],
  store: new SqliteSessionStore(db),
  cookie: { secure: true, httpOnly: true, sameSite: "Lax", path: "/" },
}));
```

Session data stays in the store. The cookie holds a signed random ID. Signing detects modification; it does not encrypt the ID. The first signing key creates new cookies, and later keys verify older cookies. Cookies verified with an older key are re-signed with the first key. Remove old keys after their cookies have expired.

A session is available on `ctx.state.session`. Declare it as `Session` in your application state type. It supports `get`, `set`, `delete`, `regenerate` and `destroy`. Call `await session.regenerate()` after successful authentication. Regeneration preserves data while invalidating the previous ID. Destroying a session deletes its store entry and expires its cookie with the configured path and domain.

`cookie` accepts `secure`, `httpOnly`, `sameSite`, `path` and `domain`. `maxAgeSeconds` controls both the store lifetime and new cookie lifetime. Cookie lifetime is not refreshed on every request. The default memory store is intended for a single process. Supply a shared store when running several workers.

`SqliteSessionStore` and `SqliteRateLimitStore` create their own tables and accept an existing database connection. The rate limit adapter increments counters atomically and keeps different rule windows independent. No database package is required.

`csrf()` checks write requests against the request URL origin and any explicitly allowed origins. It uses `Referer` when `Origin` is absent, and rejects writes when both are missing. GET, HEAD and OPTIONS pass through. Mount webhook or other non-browser endpoints outside this middleware when their authentication does not use browser cookies. Behind a reverse proxy, configure the public origin explicitly rather than trusting forwarded headers.

`bodyLimit(maxBytes)` reads and counts body chunks before downstream handlers run, rejects oversized bodies with 413, and preserves the body for subsequent JSON, form or text reads. Its memory use is bounded by the configured limit while reading. It does not change buffering in the underlying HTTP server.

## File routing

```ts
import { App, fileRoutes } from "persei";

const app = new App();
await fileRoutes(app, { routesDir: "routes" });
app.listen({ port: 8080 });
```

| File | Behavior |
| --- | --- |
| `routes/index.tsx` | `/` |
| `routes/users/[id].tsx` | `/users/:id` |
| `routes/files/[...rest].tsx` | `/files/*rest` |
| `routes/_layout.tsx` | Wraps JSX pages under this directory |
| `routes/_middleware.ts` | Middleware for this directory and descendants |
| `routes/_error.tsx` | Nearest error page for thrown failures |
| `routes/_404.tsx` | Not-found page for this directory and descendants |

Route modules export a default page component, `handler: { GET, POST, ... }`, or both. An explicit GET handler overrides the default component. Page and layout props include `params`, `state` and `url`. Layouts also receive `children`. Layouts apply to default pages and handler calls to `ctx.jsx()`. JSON, text and redirect responses are unaffected.

```tsx
export default function Layout({ children }) {
  return <html><body><main>{children}</main></body></html>;
}
```

A `_middleware.ts` module exports a middleware function or array as `handler`, or a function as its default export. Parent middleware wraps child middleware. `_error.tsx` receives `error` and `status` as well as page props. Its status is the thrown `HttpError` status or 500. If an error page fails, the parent error page gets a chance to render. Avoid displaying internal exception details in production.

Static segments take precedence over named parameters, which take precedence over catch-alls. Duplicate method and path shapes fail startup, even when parameter names differ. Route import failures reject `fileRoutes()` before any discovered routes are registered. Files beginning with an underscore are private unless they use one of the support names above. Declaration files are ignored.

## Islands and production assets

```tsx
import { App, buildIslands, defineIslands, hydrationRuntime, hydrationScriptSrc, serveStatic } from "persei";

const manifest = await buildIslands("islands", { outDir: "public/assets" });
const islands = await defineIslands("islands", { manifest });
const Counter = islands.Counter;
const app = new App();
app.use(hydrationRuntime({ manifest }));
app.use(serveStatic({ root: "public/assets", prefix: "/assets", maxAgeSeconds: 31536000 }));
app.get("/", (ctx) => ctx.jsx(
  <html><body>
    <Counter initial={0} />
    <script type="module" src={hydrationScriptSrc(manifest)} />
  </body></html>,
));
```

`buildIslands()` builds automatically at startup using the running Andromeda executable. Serve workers reuse the main process build. Build failures stop startup. Restart the application after changing an island.

For prebuilt deployments, use `loadAssetManifest()` instead and run the native bundler explicitly.

```sh
andromeda bundle islands public/assets --production \
  --entry persei/boot=persei/browser/boot.ts \
  --entry persei/preact=preact \
  --entry persei/hooks=preact/hooks \
  --entry persei/jsxRuntime=preact/jsx-runtime
```

Use `--public-path /another-prefix` to change asset URLs. The production build follows local imports, re-exports and literal dynamic imports, transforms TypeScript and JSX, vendors remote JavaScript dependencies, and rewrites imports to local content-hashed modules. It supports circular module graphs and import aliases from the nearest `andromeda.json`. All bare imports, including Preact, resolve through the application import map. The bundler has no built-in framework or JSX-library mappings. JSX transformation follows `runtime.jsx_import_source` and per-file `@jsxImportSource` pragmas. Persei supplies its own hydration boot module and names its browser entry points explicitly.

Only JavaScript and TypeScript module graphs are supported. Keep CSS and other static resources in `public`, and reference them by URL. Imports with string literals or static template literals are included in the build graph. Computed dynamic imports are preserved for the browser to resolve at runtime. Persei uses this to load island URLs from the manifest.

A graph digest invalidates asset names when a dependency changes. Shared modules are emitted once. The manifest is published after all modules are successfully generated. Old hashed files are retained so open pages can continue loading them; remove them only when those pages no longer need the old build. The build needs access to remote dependencies, but the resulting browser assets do not depend on a CDN.

The native bundler emits a generic `entries` manifest. `buildIslands()` and `loadAssetManifest()` translate Persei entry names into the framework asset manifest. Pass that manifest to `defineIslands` and `hydrationRuntime`. Missing island entries fail startup. `hydrationScriptSrc(manifest)` and `hydrationScriptTag(manifest)` use the hashed boot script. `preactImportMap(manifest)` maps Preact imports to self-hosted modules. The old boot and compatibility module URLs remain available through `hydrationRuntime({ manifest })`.

For source-based development, omit the manifest, use `andromeda bundle islands public/islands`, and pass `srcPrefix` to `defineIslands` when needed. `island(Component, { src })` remains available for manual registration.

## Other middleware and errors

`logger()`, `cors()`, `serveStatic()` and `rateLimit()` work with typed applications. Static serving supports HEAD, byte ranges and optional directory listings. Configure rate limiting with a store, rules and an optional client key function. Its default client IP helper relies on proxy headers, so choose a trustworthy key when serving directly.

Throw `HttpError` or helpers such as `badRequest`, `forbidden` and `notFound` for HTTP failures. `app.onError((error, ctx) => response)` overrides the default JSON error handler. File-based error pages handle failures within their own route scope first.

Streaming responses and WebSocket upgrades use the platform APIs directly. Return a `Response` containing a `ReadableStream`, or the response from `upgradeWebSocket(ctx.req)` imported from `andromeda:http`.

## Example applications

## Progressive Web Apps (PWA)

Use `pwa()` to serve a Web App Manifest, a generated service worker with precaching and route caching strategies, a client registration script, and an optional offline fallback page.

```tsx
import { App, pwa, PwaManifest } from "persei";

const app = new App();

app.use(pwa({
  manifest: {
    name: "My App",
    short_name: "My App",
    theme_color: "#040505",
    background_color: "#040505",
    icons: [
      { src: "/public/icons/icon-192.png", sizes: "192x192" },
      { src: "/public/icons/icon-512.png", sizes: "512x512", purpose: "maskable" },
    ],
  },
  serviceWorker: {
    cacheVersion: "my-app-v1",
    precache: ["/public/style.css"],
    offlinePage: true,
    rules: [
      { match: "/assets/", strategy: "cache-first", cacheName: "assets" },
      { match: "/public/", strategy: "stale-while-revalidate", cacheName: "static" },
    ],
  },
}));
```

Drop `<PwaManifest />` inside your SSR `<head>` (or call `pwaHeadTags()` for HTML template strings) to emit the manifest link, mobile meta tags, touch icon, and service worker registration script:

```tsx
<head>
  <PwaManifest title="My App" themeColor="#040505" icon="/public/icons/icon-192.png" />
</head>
```

For a custom JavaScript service worker file, pass its path directly (or `{ file: ... }`) to `serviceWorker`:

```ts
app.use(pwa({
  manifest: { name: "My App", theme_color: "#040505" },
  serviceWorker: `${ROOT_DIR}public/sw.js`,
}));
```

For lower-level control, `createWebManifest()`, `serializeWebManifest()`, `createServiceWorker()`, and `serviceWorkerRegisterScript()` are also exported from `persei`.

## Examples

See `examples/list-app` and `examples/pixelapp` in this repository.
