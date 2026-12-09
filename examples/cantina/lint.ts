// Fast OXC syntax checking and Andromeda-specific static lint rules.

import { transpile } from "andromeda:transpile";
import type { SnippetKind } from "./db.ts";
import type { SnippetConfig } from "./helpers.ts";

export type LintSeverity = "error" | "warning";

export interface LintDiagnostic {
  severity: LintSeverity;
  rule: string;
  line: number;
  column: number;
  message: string;
}

export interface LintResult {
  diagnostics: LintDiagnostic[];
  errorCount: number;
  warningCount: number;
  durationMs: number;
}

function stripCommentsAndStrings(line: string): string {
  return line
    .replace(/\/\/.*$/, "")
    .replace(/"(?:\\.|[^"\\])*"/g, '""')
    .replace(/'(?:\\.|[^'\\])*'/g, "''")
    .replace(/`(?:\\.|[^`\\])*`/g, "``");
}

function findApproximateErrorLine(source: string): number {
  const lines = source.split("\n");
  for (let i = 1; i <= lines.length; i++) {
    const prefix = lines.slice(0, i).join("\n");
    // Only flag a line when the remaining suffix also fails to recover or it has an obvious syntax break.
    try {
      transpile(prefix, { filename: "snippet.ts" });
    } catch {
      const openBraces = (prefix.match(/\{/g) ?? []).length;
      const closeBraces = (prefix.match(/\}/g) ?? []).length;
      const openParens = (prefix.match(/\(/g) ?? []).length;
      const closeParens = (prefix.match(/\)/g) ?? []).length;
      if (openBraces === closeBraces && openParens === closeParens) {
        return i;
      }
    }
  }
  return lines.length;
}

export function lintSnippet(code: string, kind: SnippetKind, config: SnippetConfig = {}): LintResult {
  const started = Date.now();
  const diagnostics: LintDiagnostic[] = [];
  const filename = config.jsx ? "snippet.tsx" : "snippet.ts";
  const transpileOpts = config.jsx
    ? { filename, jsxImportSource: config.jsxImportSource || "preact" }
    : { filename };

  // 1. Real TypeScript and JSX syntax check via Andromeda's built-in OXC transpiler.
  try {
    transpile(code, transpileOpts);
  } catch (err) {
    const raw = (err as Error).message || "Syntax error";
    const cleaned = raw.replace(/^Failed to parse [^:]+:\s*/i, "");
    const lineMatch = /line\s+(\d+)/i.exec(cleaned);
    const line = lineMatch ? Number(lineMatch[1]) : findApproximateErrorLine(code);
    diagnostics.push({
      severity: "error",
      rule: "syntax",
      line,
      column: 1,
      message: cleaned,
    });
  }

  // 2. Line-by-line static lint rules tailored for Andromeda snippets.
  const lines = code.split("\n");
  let inBlockComment = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const rawLine = lines[idx];
    const lineNo = idx + 1;

    if (inBlockComment) {
      if (rawLine.includes("*/")) inBlockComment = false;
      continue;
    }
    if (rawLine.includes("/*") && !rawLine.includes("*/")) {
      inBlockComment = true;
      continue;
    }

    const stripped = stripCommentsAndStrings(rawLine);

    const varMatch = /\bvar\s+([A-Za-z_$])/.exec(stripped);
    if (varMatch) {
      diagnostics.push({
        severity: "warning",
        rule: "no-var",
        line: lineNo,
        column: varMatch.index + 1,
        message: "Use const or let instead of var.",
      });
    }

    const eqMatch = /[^=!]==[^=]|[^=!]!=[^=]/.exec(stripped);
    if (eqMatch) {
      diagnostics.push({
        severity: "warning",
        rule: "eqeqeq",
        line: lineNo,
        column: eqMatch.index + 2,
        message: "Prefer strict equality (=== or !==).",
      });
    }

    const dbgMatch = /\bdebugger\b/.exec(stripped);
    if (dbgMatch) {
      diagnostics.push({
        severity: "warning",
        rule: "no-debugger",
        line: lineNo,
        column: dbgMatch.index + 1,
        message: "Remove debugger statement before publishing.",
      });
    }

    const evalMatch = /\beval\s*\(/.exec(stripped);
    if (evalMatch) {
      diagnostics.push({
        severity: "error",
        rule: "no-eval",
        line: lineNo,
        column: evalMatch.index + 1,
        message: "Avoid eval() for security and performance.",
      });
    }

    const processEnvMatch = /\bprocess\.env\b/.exec(stripped);
    if (processEnvMatch) {
      diagnostics.push({
        severity: "warning",
        rule: "andromeda-env",
        line: lineNo,
        column: processEnvMatch.index + 1,
        message: 'Use import { env } from "andromeda:process" and env.get(...) instead of process.env.',
      });
    }

    const denoMatch = /\bDeno\./.exec(stripped);
    if (denoMatch) {
      diagnostics.push({
        severity: "warning",
        rule: "andromeda-runtime",
        line: lineNo,
        column: denoMatch.index + 1,
        message: "Deno global is unavailable in Andromeda. Use andromeda:* modules or Web APIs.",
      });
    }

    const nodeImportMatch = /from\s+["'](?:node:)?(fs|path|child_process|http|crypto)["']/.exec(rawLine);
    if (nodeImportMatch) {
      const mod = nodeImportMatch[1];
      const suggestion =
        mod === "fs"
          ? "andromeda:fs"
          : mod === "child_process"
          ? "andromeda:command"
          : mod === "crypto"
          ? "global crypto.subtle"
          : "Web standard APIs or andromeda:* modules";
      diagnostics.push({
        severity: "warning",
        rule: "andromeda-imports",
        line: lineNo,
        column: nodeImportMatch.index + 1,
        message: `Node module "${mod}" may not resolve here. Prefer ${suggestion}.`,
      });
    }

    const emptyCatchMatch = /\bcatch\s*(?:\([^)]*\))?\s*\{\s*\}/.exec(stripped);
    if (emptyCatchMatch) {
      diagnostics.push({
        severity: "warning",
        rule: "no-empty-catch",
        line: lineNo,
        column: emptyCatchMatch.index + 1,
        message: "Empty catch block silently swallows errors.",
      });
    }
  }

  // 3. HTTP endpoint contract checks.
  if (kind === "http") {
    const hasHandler =
      /\bexport\s+default\b/.test(code) || /\bexport\s+(?:async\s+)?function\s+fetch\b/.test(code);
    if (!hasHandler) {
      diagnostics.push({
        severity: "error",
        rule: "http-handler-export",
        line: 1,
        column: 1,
        message: "HTTP snippets must export a default function (req: Request) => Response.",
      });
    } else if (!/\bResponse\b/.test(code)) {
      diagnostics.push({
        severity: "warning",
        rule: "http-return-response",
        line: 1,
        column: 1,
        message: "HTTP handler does not appear to construct a Response or Response.json().",
      });
    }
  }

  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.length - errorCount;

  return {
    diagnostics,
    errorCount,
    warningCount,
    durationMs: Date.now() - started,
  };
}
