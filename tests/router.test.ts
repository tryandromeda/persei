// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { App } from "../app.ts";
import { Router } from "../router.ts";

function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
}

function assertEq<T>(actual: T, expected: T, msg: string): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg}\n  actual:   ${a}\n  expected: ${b}`);
}

async function req(app: App, path: string, method = "GET"): Promise<{ status: number; body: string }> {
  const res = await app.fetch(new Request(`http://localhost${path}`, { method }));
  return { status: res.status, body: await res.text() };
}

// 1. Static routes and trailing slash handling
{
  const app = new App();
  app.get("/", (ctx) => ctx.text("root"));
  app.get("/about", (ctx) => ctx.text("about"));
  app.post("/about", (ctx) => ctx.text("post-about"));

  assertEq((await req(app, "/")).body, "root", "root static");
  assertEq((await req(app, "/about")).body, "about", "exact static");
  assertEq((await req(app, "/about/")).body, "about", "trailing slash static");
  assertEq((await req(app, "/about", "POST")).body, "post-about", "method dispatch");
  assertEq((await req(app, "/missing")).status, 404, "404 on miss");
}

// 2. Dynamic params, decoding, and malformed percent encoding
{
  const app = new App();
  app.get("/users/:uid/posts/:pid", (ctx) => ctx.json(ctx.params));

  const ok = await req(app, "/users/alice%20smith/posts/42");
  assertEq(ok.status, 200, "param match status");
  assertEq(JSON.parse(ok.body), { uid: "alice smith", pid: "42" }, "param decode");

  const bad = await req(app, "/users/%ZZ/posts/42");
  assertEq(bad.status, 400, "malformed percent encoding returns 400");
}

// 3. Wildcard routes
{
  const app = new App();
  app.get("/files/*rest", (ctx) => ctx.text(`file:${ctx.params.rest}`));
  app.get("/*catchall", (ctx) => ctx.text(`all:${ctx.params.catchall}`));

  assertEq((await req(app, "/files")).body, "file:", "empty wildcard");
  assertEq((await req(app, "/files/a/b%20c/d.txt")).body, "file:a/b c/d.txt", "nested wildcard");
  assertEq((await req(app, "/other/path")).body, "all:other/path", "root wildcard");
}

// 4. Registration order preservation with next() and ALL
{
  const app = new App();
  const order: string[] = [];

  app.all("/items/:id", async (ctx, next) => {
    order.push(`all:${ctx.params.id}`);
    await next();
  });
  app.get("/items/special", async (_ctx, next) => {
    order.push("static");
    await next();
  });
  app.get("/items/:name", (ctx) => {
    order.push(`param:${ctx.params.name}`);
    return ctx.text(order.join(","));
  });

  const res = await req(app, "/items/special");
  assertEq(res.body, "all:special,static,param:special", "registration order preserved");
}

// 5. Middleware ordering, prefix middleware, and mounted sub-routers
{
  const app = new App();
  const trace: string[] = [];

  app.use(async (_ctx, next) => {
    trace.push("before");
    await next();
    trace.push("after");
  });

  app.use("/admin", async (_ctx, next) => {
    trace.push("admin-mw");
    await next();
  });

  const sub = new Router();
  sub.get("/ping", (ctx) => {
    trace.push("sub-ping");
    return ctx.text("pong");
  });
  sub.get("/fall", async (_ctx, next) => {
    trace.push("sub-fall");
    await next();
  });

  app.use("/api", sub);
  app.get("/api/fall", (ctx) => {
    trace.push(`root-fall:${ctx.path}`);
    return ctx.text("fell-through");
  });
  app.get("/admin/home", (ctx) => {
    trace.push("admin-home");
    return ctx.text("home");
  });

  const ping = await req(app, "/api/ping");
  assertEq(ping.body, "pong", "sub-router match");
  assertEq(trace, ["before", "sub-ping", "after"], "sub-router trace");

  trace.length = 0;
  const fall = await req(app, "/api/fall");
  assertEq(fall.body, "fell-through", "sub-router fallthrough");
  assertEq(trace, ["before", "sub-fall", "root-fall:/api/fall", "after"], "sub-router path restored on fallthrough");

  trace.length = 0;
  const admin = await req(app, "/admin/home");
  assertEq(admin.body, "home", "prefix middleware match");
  assertEq(trace, ["before", "admin-mw", "admin-home", "after"], "prefix middleware trace");
}

// 6. Calling next() twice rejects
{
  const app = new App();
  app.use(async (_ctx, next) => {
    await next();
    await next();
  });
  app.get("/dup", (ctx) => ctx.text("ok"));

  const res = await req(app, "/dup");
  assertEq(res.status, 500, "double next() triggers error handler");
}

// 7. Quick dispatch microbenchmark across 100 routes
{
  const app = new App();
  for (let i = 0; i < 50; i++) {
    app.get(`/static/route/${i}`, (ctx) => ctx.text(`s${i}`));
  }
  for (let i = 0; i < 50; i++) {
    app.get(`/dyn/r${i}/:id/detail`, (ctx) => ctx.text(ctx.params.id));
  }

  const iters = 1000;
  const t0 = performance.now();
  for (let i = 0; i < iters; i++) {
    const r1 = await app.fetch(new Request("http://localhost/static/route/49"));
    assert(r1.status === 200, "bench static");
    const r2 = await app.fetch(new Request("http://localhost/dyn/r49/item123/detail"));
    assert(r2.status === 200, "bench dynamic");
  }
  const elapsed = Math.round((performance.now() - t0) * 10) / 10;
  console.log(`All router tests passed! (${iters * 2} requests across 100 routes in ${elapsed}ms)`);
}
