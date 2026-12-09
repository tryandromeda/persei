// Isolated Andromeda subprocess runner for script and HTTP snippets.

import { Command } from "andromeda:command";
import { mkdirAll, readTextFile, removeAll, writeTextFile } from "andromeda:fs";
import { env, execPath } from "andromeda:process";
import type { SnippetConfig } from "./helpers.ts";

const RUN_ROOT = (env.get("CANTINA_RUN_DIR") ?? "/tmp/andromeda-cantina-runs").replace(/\/+$/, "");
const CACHE_ROOT = (env.get("CANTINA_CACHE_DIR") ?? "/tmp/andromeda-cantina-cache").replace(/\/+$/, "");
const SANDBOX_MODE = (env.get("CANTINA_SANDBOX") ?? "none").toLowerCase();
const SCRIPT_TIMEOUT_MS = Number(env.get("CANTINA_SCRIPT_TIMEOUT_MS") ?? "5000");
const HTTP_TIMEOUT_MS = Number(env.get("CANTINA_HTTP_TIMEOUT_MS") ?? "8000");
const MAX_LOG_CHARS = 64 * 1024;

export interface ScriptExecutionResult {
  status: "ok" | "error" | "timeout";
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
}

export interface HttpInvocationInput {
  method: string;
  url: string;
  headers: Record<string, string>;
  bodyBase64: string;
}

export interface HttpExecutionResult {
  status: "ok" | "error" | "timeout";
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
  httpStatus: number;
  responseHeaders: [string, string][];
  responseBody: Uint8Array;
}

function truncateLog(text: string): string {
  if (text.length <= MAX_LOG_CHARS) return text;
  return `${text.slice(0, MAX_LOG_CHARS)}\n... [output truncated at ${MAX_LOG_CHARS} chars]`;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function buildSubprocessEnv(
  runDir: string,
  userEnv: Record<string, string>,
  extra: Record<string, string> = {},
): Record<string, string> {
  const clean: Record<string, string> = {
    PATH: env.get("PATH") ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: CACHE_ROOT,
    XDG_CACHE_HOME: CACHE_ROOT,
    TMPDIR: runDir,
    NO_COLOR: "1",
  };
  for (const [k, v] of Object.entries(userEnv)) {
    if (k === "PATH" || k === "HOME" || k === "TMPDIR" || k === "XDG_CACHE_HOME" || k.startsWith("CANTINA_")) continue;
    clean[k] = v;
  }
  for (const [k, v] of Object.entries(extra)) {
    clean[k] = v;
  }
  return clean;
}

async function writeGeneratedConfig(runDir: string, config: SnippetConfig): Promise<void> {
  const hasImports = config.imports && Object.keys(config.imports).length > 0;
  if (!config.jsx && !hasImports) return;

  const doc: Record<string, unknown> = {
    name: "cantina-snippet",
  };
  if (config.jsx) {
    doc.runtime = {
      jsx_import_source: config.jsxImportSource || "preact",
    };
  }
  if (hasImports) {
    doc.imports = config.imports;
  }
  await writeTextFile(`${runDir}/andromeda.json`, JSON.stringify(doc, null, 2));
}

async function spawnWithTimeout(
  args: string[],
  cwd: string,
  subEnv: Record<string, string>,
  timeoutMs: number,
): Promise<{
  timedOut: boolean;
  success: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
}> {
  const started = Date.now();
  const useBwrap = SANDBOX_MODE === "bwrap";
  const program = useBwrap ? "bwrap" : execPath();
  const finalArgs = useBwrap
    ? [
      "--unshare-pid",
      "--die-with-parent",
      "--ro-bind", "/", "/",
      "--dev", "/dev",
      "--proc", "/proc",
      "--tmpfs", "/tmp",
      "--bind", cwd, cwd,
      "--bind", CACHE_ROOT, CACHE_ROOT,
      "--chdir", cwd,
      execPath(),
      ...args,
    ]
    : args;

  const cmd = new Command(program, {
    args: finalArgs,
    cwd,
    clearEnv: true,
    env: subEnv,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
  });
  const child = cmd.spawn();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      child.kill("SIGKILL");
    } catch {
      // Process may have already exited.
    }
  }, timeoutMs);

  try {
    const out = await child.output();
    clearTimeout(timer);
    return {
      timedOut,
      success: !timedOut && out.success,
      code: timedOut ? null : out.code,
      stdout: truncateLog(out.stdout),
      stderr: truncateLog(out.stderr),
      durationMs: Date.now() - started,
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      timedOut,
      success: false,
      code: null,
      stdout: "",
      stderr: truncateLog((err as Error).message || String(err)),
      durationMs: Date.now() - started,
    };
  }
}

export async function runScriptSnippet(
  code: string,
  userEnv: Record<string, string>,
  config: SnippetConfig = {},
): Promise<ScriptExecutionResult> {
  const runDir = `${RUN_ROOT}/${crypto.randomUUID()}`;
  const entryName = config.jsx ? "snippet.tsx" : "snippet.ts";
  const entryPath = `${runDir}/${entryName}`;
  await mkdirAll(runDir);
  await mkdirAll(CACHE_ROOT);
  try {
    await writeGeneratedConfig(runDir, config);
    await writeTextFile(entryPath, code);
    const res = await spawnWithTimeout(
      ["run", entryPath],
      runDir,
      buildSubprocessEnv(runDir, userEnv),
      SCRIPT_TIMEOUT_MS,
    );
    if (res.timedOut) {
      return {
        status: "timeout",
        exitCode: null,
        durationMs: res.durationMs,
        stdout: res.stdout,
        stderr: res.stderr || `Execution timed out after ${SCRIPT_TIMEOUT_MS}ms.`,
      };
    }
    return {
      status: res.success ? "ok" : "error",
      exitCode: res.code,
      durationMs: res.durationMs,
      stdout: res.stdout,
      stderr: res.stderr,
    };
  } finally {
    try {
      await removeAll(runDir);
    } catch {
      // Ignore cleanup races.
    }
  }
}

const HTTP_HARNESS_SOURCE = `
import { readTextFile, writeTextFile } from "andromeda:fs";
import { env } from "andromeda:process";

function decodeBase64(b64) {
  if (!b64) return new Uint8Array(0);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function encodeBase64(bytes) {
  let bin = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

const reqFile = env.get("CANTINA_REQ_FILE");
const resFile = env.get("CANTINA_RES_FILE");
const rawReq = JSON.parse(await readTextFile(reqFile));
const hasBody = rawReq.method !== "GET" && rawReq.method !== "HEAD" && rawReq.bodyBase64;
const request = new Request(rawReq.url, {
  method: rawReq.method,
  headers: rawReq.headers,
  body: hasBody ? decodeBase64(rawReq.bodyBase64) : undefined,
});

const mod = await import(env.get("CANTINA_ENTRY_SPECIFIER") || "./snippet.ts");
const handler = typeof mod.default === "function"
  ? mod.default
  : typeof mod.fetch === "function"
  ? mod.fetch
  : null;

if (!handler) {
  throw new Error("HTTP snippet must export a default function (req: Request) => Response.");
}

const response = await handler(request);
if (!(response instanceof Response)) {
  throw new Error("HTTP snippet handler must return a Response object.");
}

const buf = new Uint8Array(await response.arrayBuffer());
if (buf.byteLength > 2 * 1024 * 1024) {
  throw new Error("Response body exceeds 2 MiB limit.");
}

const headers = [];
response.headers.forEach((value, key) => {
  headers.push([key, value]);
});

await writeTextFile(resFile, JSON.stringify({
  status: response.status,
  headers,
  bodyBase64: encodeBase64(buf),
}));
`;

export async function runHttpSnippet(
  code: string,
  input: HttpInvocationInput,
  userEnv: Record<string, string>,
  config: SnippetConfig = {},
): Promise<HttpExecutionResult> {
  const runDir = `${RUN_ROOT}/${crypto.randomUUID()}`;
  const entryName = config.jsx ? "snippet.tsx" : "snippet.ts";
  const snippetPath = `${runDir}/${entryName}`;
  const harnessPath = `${runDir}/_harness.ts`;
  const reqFile = `${runDir}/_req.json`;
  const resFile = `${runDir}/_res.json`;

  await mkdirAll(runDir);
  await mkdirAll(CACHE_ROOT);
  try {
    await writeGeneratedConfig(runDir, config);
    await writeTextFile(snippetPath, code);
    await writeTextFile(harnessPath, HTTP_HARNESS_SOURCE);
    await writeTextFile(reqFile, JSON.stringify(input));

    const res = await spawnWithTimeout(
      ["run", harnessPath],
      runDir,
      buildSubprocessEnv(runDir, userEnv, {
        CANTINA_REQ_FILE: reqFile,
        CANTINA_RES_FILE: resFile,
        CANTINA_ENTRY_SPECIFIER: `./${entryName}`,
      }),
      HTTP_TIMEOUT_MS,
    );

    if (res.timedOut) {
      return {
        status: "timeout",
        exitCode: null,
        durationMs: res.durationMs,
        stdout: res.stdout,
        stderr: res.stderr || `HTTP endpoint timed out after ${HTTP_TIMEOUT_MS}ms.`,
        httpStatus: 504,
        responseHeaders: [["content-type", "text/plain; charset=utf-8"]],
        responseBody: new TextEncoder().encode("Gateway Timeout: snippet exceeded execution limit."),
      };
    }

    if (!res.success) {
      return {
        status: "error",
        exitCode: res.code,
        durationMs: res.durationMs,
        stdout: res.stdout,
        stderr: res.stderr || "Snippet exited with an error.",
        httpStatus: 500,
        responseHeaders: [["content-type", "text/plain; charset=utf-8"]],
        responseBody: new TextEncoder().encode(
          `Snippet execution error:\n${res.stderr || "Unknown error"}`,
        ),
      };
    }

    try {
      const parsed = JSON.parse(await readTextFile(resFile)) as {
        status: number;
        headers: [string, string][];
        bodyBase64: string;
      };
      return {
        status: "ok",
        exitCode: res.code,
        durationMs: res.durationMs,
        stdout: res.stdout,
        stderr: res.stderr,
        httpStatus: parsed.status || 200,
        responseHeaders: parsed.headers ?? [],
        responseBody: base64ToBytes(parsed.bodyBase64 ?? ""),
      };
    } catch (err) {
      const msg = (err as Error).message || String(err);
      return {
        status: "error",
        exitCode: res.code,
        durationMs: res.durationMs,
        stdout: res.stdout,
        stderr: truncateLog(`${res.stderr}\nFailed to read HTTP response: ${msg}`.trim()),
        httpStatus: 500,
        responseHeaders: [["content-type", "text/plain; charset=utf-8"]],
        responseBody: new TextEncoder().encode(`Invalid snippet response: ${msg}`),
      };
    }
  } finally {
    try {
      await removeAll(runDir);
    } catch {
      // Ignore cleanup races.
    }
  }
}
