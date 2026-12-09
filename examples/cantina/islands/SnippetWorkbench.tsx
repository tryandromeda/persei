/** @jsxImportSource preact */

import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  GitCompare,
  GitFork,
  Globe,
  History,
  Lock,
  Play,
  Radio,
  RotateCcw,
  Save,
  Send,
  Settings,
  Star,
  Terminal,
  Trash2,
  Wand2,
} from "lucide-preact";
import { useEffect, useRef, useState } from "preact/hooks";

// Inline browser-safe TypeScript highlighter matching tryandromeda.dev token classes.
const HL_KEYWORDS = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
  "debugger", "default", "delete", "do", "else", "enum", "export", "extends",
  "false", "finally", "for", "from", "function", "if", "implements", "import",
  "in", "instanceof", "interface", "let", "new", "null", "of", "private",
  "protected", "public", "readonly", "return", "static", "super", "switch",
  "this", "throw", "true", "try", "type", "typeof", "undefined", "var", "void",
  "while", "yield",
]);

const HL_TYPES = new Set([
  "Array", "BigInt", "Boolean", "Date", "Error", "Headers", "Map", "Number",
  "Object", "Promise", "Record", "RegExp", "Request", "Response", "Set",
  "String", "Symbol", "Uint8Array", "URL", "URLSearchParams", "any", "bigint",
  "boolean", "never", "number", "object", "string", "unknown",
]);

const HL_TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b0x[0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function highlightCode(source: string): string {
  let out = "";
  let lastIndex = 0;
  HL_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = HL_TOKEN_RE.exec(source)) !== null) {
    const start = match.index;
    const token = match[0];
    if (start > lastIndex) out += escapeHtml(source.slice(lastIndex, start));
    const first = token[0];
    let cls = "";
    if (first === "/" && (token[1] === "/" || token[1] === "*")) {
      cls = "syntax-comment";
    } else if (first === '"' || first === "'" || first === "`") {
      cls = "syntax-string";
    } else if (first >= "0" && first <= "9") {
      cls = "syntax-number";
    } else if (HL_KEYWORDS.has(token)) {
      cls = "syntax-keyword";
    } else if (HL_TYPES.has(token) || (first >= "A" && first <= "Z" && /[a-z]/.test(token))) {
      cls = "syntax-type";
    } else {
      const nextChar = source[HL_TOKEN_RE.lastIndex];
      const prevChar = start > 0 ? source[start - 1] : "";
      if (nextChar === "(") cls = "syntax-function";
      else if (prevChar === ".") cls = "syntax-property";
    }
    const escaped = escapeHtml(token);
    out += cls ? `<span class="${cls}">${escaped}</span>` : escaped;
    lastIndex = HL_TOKEN_RE.lastIndex;
  }
  if (lastIndex < source.length) out += escapeHtml(source.slice(lastIndex));
  return out + "\n";
}

interface DiffLine {
  type: "same" | "add" | "del";
  text: string;
}

function computeLineDiff(oldText: string, newText: string): DiffLine[] {
  const a = oldText.split("\n");
  const b = newText.split("\n");
  const m = a.length;
  const n = b.length;
  if (m * n > 250_000) {
    return [
      ...a.map((text): DiffLine => ({ type: "del", text })),
      ...b.map((text): DiffLine => ({ type: "add", text })),
    ];
  }
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      out.push({ type: "same", text: a[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      out.push({ type: "del", text: a[i++] });
    } else {
      out.push({ type: "add", text: b[j++] });
    }
  }
  while (i < m) out.push({ type: "del", text: a[i++] });
  while (j < n) out.push({ type: "add", text: b[j++] });
  return out;
}

interface SnippetConfig {
  jsx?: boolean;
  jsxImportSource?: string;
  imports?: Record<string, string>;
}

interface ImportEntry {
  key: string;
  url: string;
}

const PREACT_PRESET_IMPORTS: ImportEntry[] = [
  { key: "preact", url: "https://esm.sh/preact@10.29.8" },
  { key: "preact/", url: "https://esm.sh/preact@10.29.8/" },
  {
    key: "preact-render-to-string",
    url: "https://esm.sh/preact-render-to-string@6.5.13?deps=preact@10.29.8",
  },
];

interface SnippetData {
  id: number;
  slug: string;
  title: string;
  description: string;
  kind: "script" | "http";
  visibility: "public" | "private";
  tags?: string;
  code: string;
  config?: SnippetConfig;
  ownerUsername: string;
  starCount: number;
  forkCount: number;
  runCount: number;
  viewerStarred: boolean;
}

interface RunRecord {
  id: number;
  trigger: "manual" | "http";
  status: "ok" | "error" | "timeout";
  exit_code: number | null;
  http_method: string | null;
  http_path: string | null;
  http_status: number | null;
  duration_ms: number;
  stdout: string;
  stderr: string;
  created_at: string;
}

interface RevisionRecord {
  id: number;
  version: number;
  code: string;
  created_at: string;
}

interface LintDiagnostic {
  severity: "error" | "warning";
  rule: string;
  line: number;
  column: number;
  message: string;
}

interface HttpTestOutput {
  status: "ok" | "error" | "timeout";
  durationMs: number;
  httpStatus: number;
  responseHeaders: [string, string][];
  responseText: string;
  stdout: string;
  stderr: string;
}

interface ScriptOutput {
  status: "ok" | "error" | "timeout";
  exitCode: number | null;
  durationMs: number;
  stdout: string;
  stderr: string;
}

export interface SnippetWorkbenchProps {
  snippet: SnippetData;
  isOwner: boolean;
  isSignedIn: boolean;
  isPlayground?: boolean;
  liveEndpointUrl: string;
  rawUrl?: string;
  initialRuns: RunRecord[];
  initialRevisions: RevisionRecord[];
  initialDiagnostics?: LintDiagnostic[];
}

export default function SnippetWorkbench({
  snippet,
  isOwner,
  isSignedIn,
  isPlayground = false,
  liveEndpointUrl,
  rawUrl = "",
  initialRuns,
  initialRevisions,
  initialDiagnostics = [],
}: SnippetWorkbenchProps) {
  const [title, setTitle] = useState(snippet.title);
  const [slug, setSlug] = useState(snippet.slug);
  const [description, setDescription] = useState(snippet.description);
  const [tags, setTags] = useState(snippet.tags ?? "");
  const [kind, setKind] = useState<"script" | "http">(snippet.kind);
  const [visibility, setVisibility] = useState<"public" | "private">(snippet.visibility);
  const [code, setCode] = useState(snippet.code);
  const [savedCode, setSavedCode] = useState(snippet.code);

  const initialCfg = snippet.config ?? {};
  const [jsxEnabled, setJsxEnabled] = useState(Boolean(initialCfg.jsx));
  const [jsxImportSource, setJsxImportSource] = useState(initialCfg.jsxImportSource || "preact");
  const [importEntries, setImportEntries] = useState<ImportEntry[]>(
    Object.entries(initialCfg.imports ?? {}).map(([key, url]) => ({ key, url })),
  );
  const [savedConfigJson, setSavedConfigJson] = useState(JSON.stringify(initialCfg));

  const [starred, setStarred] = useState(snippet.viewerStarred);
  const [starCount, setStarCount] = useState(snippet.starCount);
  const [runs, setRuns] = useState<RunRecord[]>(initialRuns);
  const [revisions, setRevisions] = useState<RevisionRecord[]>(initialRevisions);
  const [diagnostics, setDiagnostics] = useState<LintDiagnostic[]>(initialDiagnostics);
  const [diffVersion, setDiffVersion] = useState<number | null>(null);
  const [sseConnected, setSseConnected] = useState(false);

  const [activeTab, setActiveTab] = useState<"output" | "problems" | "runs" | "revisions" | "settings">("output");
  const [running, setRunning] = useState(false);
  const [linting, setLinting] = useState(false);
  const [formatting, setFormatting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [forking, setForking] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedCli, setCopiedCli] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");
  const [cmReady, setCmReady] = useState(false);

  const [scriptOut, setScriptOut] = useState<ScriptOutput | null>(null);
  const [httpOut, setHttpOut] = useState<HttpTestOutput | null>(null);

  const [reqMethod, setReqMethod] = useState("GET");
  const [reqPath, setReqPath] = useState("?name=traveler");
  const [reqBody, setReqBody] = useState('{\n  "hello": "cantina"\n}');

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const preRef = useRef<HTMLPreElement | null>(null);
  const gutterRef = useRef<HTMLDivElement | null>(null);
  const cmHostRef = useRef<HTMLDivElement | null>(null);
  const cmViewRef = useRef<{
    state: { doc: { toString(): string; line(n: number): { from: number; to: number }; lines: number } };
    dispatch(spec: unknown): void;
    focus(): void;
    destroy(): void;
  } | null>(null);

  const buildCurrentConfig = (): SnippetConfig => {
    const imports: Record<string, string> = {};
    for (const entry of importEntries) {
      const k = entry.key.trim();
      const u = entry.url.trim();
      if (k && u) imports[k] = u;
    }
    const cfg: SnippetConfig = {};
    if (jsxEnabled) {
      cfg.jsx = true;
      cfg.jsxImportSource = jsxImportSource.trim() || "preact";
    }
    if (Object.keys(imports).length > 0) {
      cfg.imports = imports;
    }
    return cfg;
  };

  const currentConfigJson = JSON.stringify(buildCurrentConfig());
  const isDirty =
    code !== savedCode ||
    title !== snippet.title ||
    slug !== snippet.slug ||
    description !== snippet.description ||
    tags !== (snippet.tags ?? "") ||
    kind !== snippet.kind ||
    visibility !== snippet.visibility ||
    currentConfigJson !== savedConfigJson;

  const lineCount = Math.max(1, code.split("\n").length);
  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.length - errorCount;

  const lineSeverity = new Map<number, "error" | "warning">();
  for (const d of diagnostics) {
    if (d.severity === "error" || !lineSeverity.has(d.line)) {
      lineSeverity.set(d.line, d.severity);
    }
  }

  // Progressive CodeMirror 6 upgrade in the browser (SSR uses the highlighted overlay).
  useEffect(() => {
    if (typeof window === "undefined" || !cmHostRef.current) return;
    let cancelled = false;
    (async () => {
      try {
        // Match each package's exact esm.sh dependency set so @codemirror/state,
        // @codemirror/view, @codemirror/language, and @lezer/highlight resolve to singletons.
        const viewDeps = "deps=@codemirror/state@6.4.1";
        const langDeps =
          "deps=@codemirror/state@6.4.1,@codemirror/view@6.34.1,@lezer/common@1.2.3,@lezer/highlight@1.2.1";
        const fullDeps =
          "deps=@codemirror/state@6.4.1,@codemirror/view@6.34.1,@codemirror/language@6.10.3,@lezer/common@1.2.3,@lezer/highlight@1.2.1";
        const [viewMod, stateMod, cmdMod, langMod, jsMod, hlMod] = await Promise.all([
          import(`https://esm.sh/@codemirror/view@6.34.1?${viewDeps}`),
          import("https://esm.sh/@codemirror/state@6.4.1"),
          import(`https://esm.sh/@codemirror/commands@6.7.1?${fullDeps}`),
          import(`https://esm.sh/@codemirror/language@6.10.3?${langDeps}`),
          import(`https://esm.sh/@codemirror/lang-javascript@6.2.2?${fullDeps}`),
          import("https://esm.sh/@lezer/highlight@1.2.1?deps=@lezer/common@1.2.3"),
        ]);
        if (cancelled || !cmHostRef.current) return;

        const { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter } = viewMod;
        const { EditorState } = stateMod;
        const { defaultKeymap, history, historyKeymap, indentWithTab } = cmdMod;
        const { bracketMatching, indentOnInput, syntaxHighlighting, HighlightStyle } = langMod;
        const { javascript } = jsMod;
        const { tags: t } = hlMod;

        const andromedaHighlight = HighlightStyle.define([
          {
            tag: [t.keyword, t.controlKeyword, t.definitionKeyword, t.moduleKeyword, t.modifier, t.operatorKeyword],
            color: "#cb7ae4",
          },
          { tag: [t.string, t.special(t.string), t.regexp], color: "#99bf7d" },
          { tag: [t.comment, t.lineComment, t.blockComment], color: "#7f838c", fontStyle: "italic" },
          { tag: [t.number, t.bool, t.null, t.atom, t.self], color: "#d19a66" },
          { tag: [t.propertyName, t.tagName, t.attributeName], color: "#e06c75" },
          { tag: [t.typeName, t.className, t.namespace], color: "#e5c07b" },
          {
            tag: [t.function(t.variableName), t.function(t.propertyName), t.definition(t.function(t.variableName))],
            color: "#61afef",
          },
          { tag: [t.operator, t.punctuation, t.bracket], color: "#abb2bf" },
          { tag: [t.variableName, t.definition(t.variableName)], color: "#e6e6e6" },
        ]);

        const andromedaTheme = EditorView.theme(
          {
            "&": {
              height: "100%",
              minHeight: "480px",
              backgroundColor: "#080a0d",
              color: "#e6e6e6",
              fontSize: "13px",
              fontFamily: 'ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace',
            },
            ".cm-scroller": { lineHeight: "1.65", overflow: "auto" },
            ".cm-content": { padding: "12px 0", caretColor: "#61afef" },
            ".cm-gutters": {
              backgroundColor: "#080a0d",
              color: "#7f838c",
              borderRight: "1px solid #252932",
              minWidth: "44px",
            },
            ".cm-activeLine": { backgroundColor: "rgba(97, 175, 239, 0.06)" },
            ".cm-activeLineGutter": { backgroundColor: "rgba(97, 175, 239, 0.1)", color: "#e6e6e6" },
            "&.cm-focused .cm-cursor": { borderLeftColor: "#61afef" },
            "&.cm-focused .cm-selectionBackground, ::selection": {
              backgroundColor: "rgba(97, 175, 239, 0.25)",
            },
          },
          { dark: true },
        );

        const state = EditorState.create({
          doc: code,
          extensions: [
            lineNumbers(),
            highlightActiveLine(),
            highlightActiveLineGutter(),
            history(),
            bracketMatching(),
            indentOnInput(),
            javascript({ typescript: true, jsx: true }),
            syntaxHighlighting(andromedaHighlight),
            andromedaTheme,
            EditorState.readOnly.of(!isOwner),
            keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
            EditorView.updateListener.of((update: { docChanged: boolean; state: { doc: { toString(): string } } }) => {
              if (update.docChanged) {
                setCode(update.state.doc.toString());
              }
            }),
          ],
        });

        const view = new EditorView({ state, parent: cmHostRef.current });
        cmViewRef.current = view;
        setCmReady(true);
      } catch {
        // Offline or blocked CDN: keep the built-in highlighted overlay editor active.
      }
    })();

    return () => {
      cancelled = true;
      cmViewRef.current?.destroy();
      cmViewRef.current = null;
    };
  }, []);

  const replaceEditorCode = (nextCode: string) => {
    setCode(nextCode);
    const view = cmViewRef.current;
    if (view && view.state.doc.toString() !== nextCode) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.toString().length, insert: nextCode },
      });
    }
  };

  // Live Server-Sent Events subscription for external HTTP/webhook runs.
  useEffect(() => {
    if (typeof window === "undefined" || isPlayground || snippet.id <= 0) return;
    const es = new EventSource(`/api/snippets/${snippet.id}/runs/stream`);
    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);
    es.addEventListener("run", (ev: MessageEvent) => {
      try {
        const incoming = JSON.parse(ev.data) as RunRecord;
        setRuns((prev) => {
          if (prev.some((r) => r.id === incoming.id)) return prev;
          return [incoming, ...prev].slice(0, 20);
        });
      } catch {
        // Ignore malformed events.
      }
    });
    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [snippet.id, isPlayground]);

  const runLint = async (source: string, currentKind: "script" | "http", cfg: SnippetConfig) => {
    setLinting(true);
    try {
      const res = await fetch("/api/lint", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: source, kind: currentKind, config: cfg }),
      });
      if (res.ok) {
        const data = await res.json();
        setDiagnostics(data.diagnostics ?? []);
      }
    } finally {
      setLinting(false);
    }
  };

  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    const timer = setTimeout(() => {
      runLint(code, kind, buildCurrentConfig());
    }, 350);
    return () => clearTimeout(timer);
  }, [code, kind, jsxEnabled, jsxImportSource]);

  const syncScroll = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  };

  const jumpToLine = (line: number) => {
    const view = cmViewRef.current;
    if (view) {
      const safeLine = Math.max(1, Math.min(view.state.doc.lines, line));
      const info = view.state.doc.line(safeLine);
      view.dispatch({ selection: { anchor: info.from, head: info.to }, scrollIntoView: true });
      view.focus();
      return;
    }
    const ta = textareaRef.current;
    if (!ta) return;
    const lines = code.split("\n");
    const targetIdx = Math.max(0, Math.min(lines.length - 1, line - 1));
    let offset = 0;
    for (let i = 0; i < targetIdx; i++) offset += lines[i].length + 1;
    ta.focus();
    ta.setSelectionRange(offset, offset + lines[targetIdx].length);
  };

  const formatCode = async () => {
    if (!isOwner || formatting) return;
    setFormatting(true);
    try {
      const res = await fetch("/api/format", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });
      if (res.ok) {
        const data = await res.json();
        if (typeof data.code === "string") {
          replaceEditorCode(data.code);
          setStatusMessage("Formatted");
          setTimeout(() => setStatusMessage(""), 1800);
        }
      }
    } finally {
      setFormatting(false);
    }
  };

  const saveSnippet = async () => {
    if (isPlayground) {
      if (!isSignedIn) {
        location.href = "/login?next=/playground";
        return;
      }
      setSaving(true);
      try {
        const res = await fetch("/api/snippets", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            title: title || "Playground Snippet",
            slug,
            description,
            kind,
            visibility,
            tags,
            code,
            config: buildCurrentConfig(),
          }),
        });
        const data = await res.json();
        if (res.ok && data.url) {
          location.href = data.url;
        } else {
          setErrorMessage(data.error || "Failed to publish snippet.");
        }
      } finally {
        setSaving(false);
      }
      return;
    }

    if (!isOwner || saving) return;
    setSaving(true);
    setErrorMessage("");
    setStatusMessage("");
    try {
      const cfg = buildCurrentConfig();
      const res = await fetch(`/api/snippets/${snippet.id}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title, slug, description, tags, kind, visibility, code, config: cfg }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.error || "Failed to save snippet.");
        return;
      }
      setSavedCode(code);
      setSavedConfigJson(JSON.stringify(cfg));
      if (data.revisions) setRevisions(data.revisions);
      setStatusMessage("Saved");
      if (data.url && data.url !== location.pathname) {
        history.replaceState(null, "", data.url);
      }
      setTimeout(() => setStatusMessage(""), 2500);
    } catch (err) {
      setErrorMessage((err as Error).message || "Network error while saving.");
    } finally {
      setSaving(false);
    }
  };

  const runSnippet = async () => {
    if (running) return;
    setRunning(true);
    setErrorMessage("");
    setActiveTab("output");
    try {
      const cfg = buildCurrentConfig();
      const payload = kind === "script"
        ? { code: isOwner ? code : undefined, kind, config: isOwner ? cfg : undefined }
        : {
          code: isOwner ? code : undefined,
          kind,
          config: isOwner ? cfg : undefined,
          method: reqMethod,
          path: reqPath,
          headers: reqMethod !== "GET" && reqMethod !== "HEAD"
            ? { "content-type": "application/json" }
            : {},
          body: reqMethod !== "GET" && reqMethod !== "HEAD" ? reqBody : "",
        };

      const target = isPlayground ? "/api/playground/run" : `/api/snippets/${snippet.id}/run`;
      const res = await fetch(target, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMessage(data.error || "Execution failed.");
        return;
      }
      if (data.kind === "script") {
        setScriptOut(data.result);
      } else {
        setHttpOut(data.result);
      }
      if (data.run) {
        setRuns((prev) => (prev.some((r) => r.id === data.run.id) ? prev : [data.run, ...prev].slice(0, 20)));
      }
    } catch (err) {
      setErrorMessage((err as Error).message || "Network error while running snippet.");
    } finally {
      setRunning(false);
    }
  };

  const forkSnippet = async () => {
    if (!isSignedIn) {
      location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
      return;
    }
    if (forking) return;
    setForking(true);
    try {
      const res = await fetch(`/api/snippets/${snippet.id}/fork`, { method: "POST" });
      const data = await res.json();
      if (res.ok && data.url) {
        location.href = data.url;
      } else {
        setErrorMessage(data.error || "Failed to fork snippet.");
      }
    } finally {
      setForking(false);
    }
  };

  const toggleStar = async () => {
    if (!isSignedIn) {
      location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
      return;
    }
    const res = await fetch(`/api/snippets/${snippet.id}/star`, {
      method: starred ? "DELETE" : "POST",
    });
    if (res.ok) {
      const data = await res.json();
      setStarred(data.starred);
      setStarCount(data.count);
    }
  };

  const restoreRevision = async (version: number) => {
    if (!isOwner) return;
    const res = await fetch(`/api/snippets/${snippet.id}/revisions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ version }),
    });
    const data = await res.json();
    if (res.ok) {
      replaceEditorCode(data.code);
      setSavedCode(data.code);
      setRevisions(data.revisions);
      setDiffVersion(null);
      setStatusMessage(`Restored v${version}`);
      setTimeout(() => setStatusMessage(""), 2500);
    }
  };

  const deleteSnippet = async () => {
    if (!isOwner) return;
    if (!confirm(`Delete @${snippet.ownerUsername}/${slug}? This cannot be undone.`)) return;
    const res = await fetch(`/api/snippets/${snippet.id}`, { method: "DELETE" });
    const data = await res.json();
    if (res.ok) {
      location.href = data.redirect || "/";
    } else {
      setErrorMessage(data.error || "Failed to delete snippet.");
    }
  };

  const copyEndpoint = () => {
    navigator.clipboard?.writeText(liveEndpointUrl);
    setCopiedUrl(true);
    setTimeout(() => setCopiedUrl(false), 1800);
  };

  const copyCliCommand = () => {
    navigator.clipboard?.writeText(`andromeda run ${rawUrl}`);
    setCopiedCli(true);
    setTimeout(() => setCopiedCli(false), 1800);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        runSnippet();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        if (isOwner) {
          e.preventDefault();
          saveSnippet();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const handleEditorKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Tab" && isOwner) {
      e.preventDefault();
      const target = e.currentTarget as HTMLTextAreaElement;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      const next = code.slice(0, start) + "  " + code.slice(end);
      setCode(next);
      requestAnimationFrame(() => {
        target.selectionStart = target.selectionEnd = start + 2;
      });
    }
  };

  return (
    <div className="workbench">
      <div className="wb-toolbar">
        <div className="wb-title-bar">
          {isOwner ? (
            <input
              type="text"
              className="wb-title-input"
              value={title}
              onInput={(e) => setTitle((e.currentTarget as HTMLInputElement).value)}
              aria-label="Snippet title"
            />
          ) : (
            <h1 className="wb-title">{title}</h1>
          )}

          {isOwner ? (
            <div className="wb-pills">
              <button
                type="button"
                className={kind === "script" ? "pill-btn active" : "pill-btn"}
                onClick={() => setKind("script")}
              >
                <Terminal size={12} /> Script
              </button>
              <button
                type="button"
                className={kind === "http" ? "pill-btn active" : "pill-btn"}
                onClick={() => setKind("http")}
              >
                <Globe size={12} /> HTTP
              </button>
              {!isPlayground ? (
                <button
                  type="button"
                  className="pill-btn"
                  onClick={() => setVisibility(visibility === "public" ? "private" : "public")}
                  title="Toggle visibility"
                >
                  {visibility === "private" ? <Lock size={12} /> : <Globe size={12} />}
                  {visibility === "private" ? "Private" : "Public"}
                </button>
              ) : null}
            </div>
          ) : (
            <span className={kind === "http" ? "badge badge-http" : "badge badge-script"}>
              {kind === "http" ? <Globe size={11} /> : <Terminal size={11} />}
              {kind === "http" ? "HTTP" : "Script"}
            </span>
          )}
        </div>

        <div className="wb-actions">
          {statusMessage ? <span className="wb-status-ok">{statusMessage}</span> : null}
          <button
            type="button"
            className="btn-primary"
            onClick={runSnippet}
            disabled={running}
            title="Run snippet (Cmd/Ctrl + Enter)"
          >
            <Play size={13} /> {running ? "Running..." : kind === "http" ? "Send" : "Run"}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              runLint(code, kind, buildCurrentConfig());
              setActiveTab("problems");
            }}
            disabled={linting}
            title="Check syntax and lint rules"
          >
            {errorCount > 0 ? (
              <AlertCircle size={13} className="lint-err-icon" />
            ) : warningCount > 0 ? (
              <AlertTriangle size={13} className="lint-warn-icon" />
            ) : (
              <CheckCircle2 size={13} className="lint-ok-icon" />
            )}
            Lint
          </button>
          {isOwner ? (
            <button
              type="button"
              className="btn-secondary"
              onClick={formatCode}
              disabled={formatting}
              title="Format code"
            >
              <Wand2 size={13} /> Format
            </button>
          ) : null}
          {isOwner ? (
            <button
              type="button"
              className={isDirty && !isPlayground ? "btn-secondary dirty" : "btn-secondary"}
              onClick={saveSnippet}
              disabled={saving}
              title={isPlayground ? "Publish snippet to your account" : "Save changes (Cmd/Ctrl + S)"}
            >
              <Save size={13} />{" "}
              {saving
                ? "Saving..."
                : isPlayground
                ? isSignedIn
                  ? "Publish"
                  : "Sign up to save"
                : isDirty
                ? "Save*"
                : "Save"}
            </button>
          ) : null}
          {!isPlayground ? (
            <>
              <button type="button" className="btn-secondary" onClick={forkSnippet} disabled={forking}>
                <GitFork size={13} /> {forking ? "Forking..." : "Fork"}
              </button>
              <button
                type="button"
                className={starred ? "star-btn starred" : "star-btn"}
                onClick={toggleStar}
              >
                <Star size={13} fill={starred ? "currentColor" : "none"} />
                <span>{starCount}</span>
              </button>
            </>
          ) : null}
        </div>
      </div>

      {errorMessage ? <p className="alert-error">{errorMessage}</p> : null}

      {!isPlayground && (kind === "http" || rawUrl) ? (
        <div className="endpoint-bar-stack">
          {kind === "http" && liveEndpointUrl ? (
            <div className="endpoint-banner">
              <span className="endpoint-label">LIVE ENDPOINT</span>
              <code className="endpoint-url">{liveEndpointUrl}</code>
              <div className="endpoint-btns">
                <button type="button" className="btn-ghost-sm" onClick={copyEndpoint}>
                  {copiedUrl ? <Check size={12} /> : <Copy size={12} />}
                  {copiedUrl ? "Copied" : "Copy"}
                </button>
                <a href={liveEndpointUrl} target="_blank" rel="noreferrer" className="btn-ghost-sm">
                  <ExternalLink size={12} /> Open
                </a>
              </div>
            </div>
          ) : null}
          {rawUrl ? (
            <div className="endpoint-banner raw-banner">
              <span className="endpoint-label raw-label">RUN LOCALLY</span>
              <code className="endpoint-url">andromeda run {rawUrl}</code>
              <div className="endpoint-btns">
                <button type="button" className="btn-ghost-sm" onClick={copyCliCommand}>
                  {copiedCli ? <Check size={12} /> : <Copy size={12} />}
                  {copiedCli ? "Copied" : "Copy CLI"}
                </button>
                <a href={rawUrl} target="_blank" rel="noreferrer" className="btn-ghost-sm">
                  <ExternalLink size={12} /> Raw
                </a>
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="wb-split">
        <div className="wb-editor-pane">
          <div className="pane-header">
            <span>
              {slug}.{jsxEnabled ? "tsx" : "ts"}
              {jsxEnabled ? <span className="runtime-tag">JSX ({jsxImportSource || "preact"})</span> : null}
              {importEntries.filter((e) => e.key.trim() && e.url.trim()).length > 0 ? (
                <span className="runtime-tag">
                  {importEntries.filter((e) => e.key.trim() && e.url.trim()).length} imports
                </span>
              ) : null}
            </span>
            <span className="muted">
              {isOwner ? "Cmd+Enter to run, Cmd+S to save" : "Read-only (fork to edit)"}
            </span>
          </div>
          <div className="editor-wrap">
            <div
              ref={cmHostRef}
              className={cmReady ? "cm-host active" : "cm-host"}
            />
            {!cmReady ? (
              <>
                <div className="line-gutter" ref={gutterRef} aria-hidden="true">
                  {Array.from({ length: lineCount }, (_, i) => {
                    const lineNum = i + 1;
                    const sev = lineSeverity.get(lineNum);
                    const cls = sev === "error"
                      ? "gutter-line gutter-err"
                      : sev === "warning"
                      ? "gutter-line gutter-warn"
                      : "gutter-line";
                    return (
                      <div key={lineNum} className={cls}>
                        {lineNum}
                      </div>
                    );
                  })}
                </div>
                <div className="editor-stage">
                  <pre
                    ref={preRef}
                    className="editor-highlight"
                    aria-hidden="true"
                    dangerouslySetInnerHTML={{ __html: highlightCode(code) }}
                  />
                  <textarea
                    ref={textareaRef}
                    className="editor-textarea editor-overlay"
                    value={code}
                    readOnly={!isOwner}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoComplete="off"
                    autoCorrect="off"
                    onInput={(e) => setCode((e.currentTarget as HTMLTextAreaElement).value)}
                    onScroll={syncScroll}
                    onKeyDown={handleEditorKeyDown}
                  />
                </div>
              </>
            ) : null}
          </div>
        </div>

        <div className="wb-output-pane">
          <div className="pane-tabs">
            <button
              type="button"
              className={activeTab === "output" ? "tab-btn active" : "tab-btn"}
              onClick={() => setActiveTab("output")}
            >
              <Terminal size={12} /> Output
            </button>
            <button
              type="button"
              className={activeTab === "problems" ? "tab-btn active" : "tab-btn"}
              onClick={() => setActiveTab("problems")}
            >
              {errorCount > 0 ? (
                <AlertCircle size={12} className="lint-err-icon" />
              ) : warningCount > 0 ? (
                <AlertTriangle size={12} className="lint-warn-icon" />
              ) : (
                <CheckCircle2 size={12} className="lint-ok-icon" />
              )}
              Problems
              {diagnostics.length > 0 ? (
                <span className={errorCount > 0 ? "tab-badge err" : "tab-badge warn"}>
                  {diagnostics.length}
                </span>
              ) : null}
            </button>
            {!isPlayground ? (
              <button
                type="button"
                className={activeTab === "runs" ? "tab-btn active" : "tab-btn"}
                onClick={() => setActiveTab("runs")}
              >
                <Radio size={12} className={sseConnected ? "live-dot" : undefined} /> Runs ({runs.length})
              </button>
            ) : null}
            {!isPlayground ? (
              <button
                type="button"
                className={activeTab === "revisions" ? "tab-btn active" : "tab-btn"}
                onClick={() => setActiveTab("revisions")}
              >
                <History size={12} /> Revisions ({revisions.length})
              </button>
            ) : null}
            <button
              type="button"
              className={activeTab === "settings" ? "tab-btn active" : "tab-btn"}
              onClick={() => setActiveTab("settings")}
            >
              <Settings size={12} /> Runtime
            </button>
          </div>

          <div className="pane-body">
            {activeTab === "output" ? (
              <div className="output-panel">
                {kind === "http" ? (
                  <div className="http-tester">
                    <div className="http-req-row">
                      <select
                        value={reqMethod}
                        onChange={(e) => setReqMethod((e.currentTarget as HTMLSelectElement).value)}
                        aria-label="HTTP method"
                      >
                        <option value="GET">GET</option>
                        <option value="POST">POST</option>
                        <option value="PUT">PUT</option>
                        <option value="PATCH">PATCH</option>
                        <option value="DELETE">DELETE</option>
                      </select>
                      <input
                        type="text"
                        value={reqPath}
                        onInput={(e) => setReqPath((e.currentTarget as HTMLInputElement).value)}
                        placeholder="?name=luke or /subpath"
                        aria-label="Request subpath or query"
                      />
                      <button
                        type="button"
                        className="btn-primary-sm"
                        onClick={runSnippet}
                        disabled={running}
                      >
                        <Send size={12} /> Send
                      </button>
                    </div>
                    {reqMethod !== "GET" && reqMethod !== "HEAD" ? (
                      <textarea
                        className="http-body-input"
                        rows={4}
                        value={reqBody}
                        onInput={(e) => setReqBody((e.currentTarget as HTMLTextAreaElement).value)}
                        spellCheck={false}
                        placeholder="Request body (JSON)"
                      />
                    ) : null}

                    {httpOut ? (
                      <div className="run-result">
                        <div className="result-meta">
                          <span
                            className={
                              httpOut.httpStatus >= 200 && httpOut.httpStatus < 400
                                ? "status-pill ok"
                                : "status-pill err"
                            }
                          >
                            HTTP {httpOut.httpStatus}
                          </span>
                          <span className="muted">{httpOut.durationMs}ms</span>
                        </div>
                        <div className="out-label">Response body</div>
                        <pre className="out-pre">{httpOut.responseText || "(empty body)"}</pre>
                        {httpOut.responseHeaders.length > 0 ? (
                          <>
                            <div className="out-label">Headers</div>
                            <pre className="out-pre out-pre-sm">
                              {httpOut.responseHeaders.map(([k, v]) => `${k}: ${v}`).join("\n")}
                            </pre>
                          </>
                        ) : null}
                        {httpOut.stdout ? (
                          <>
                            <div className="out-label">Console stdout</div>
                            <pre className="out-pre">{httpOut.stdout}</pre>
                          </>
                        ) : null}
                        {httpOut.stderr ? (
                          <>
                            <div className="out-label err-text">Stderr</div>
                            <pre className="out-pre err-pre">{httpOut.stderr}</pre>
                          </>
                        ) : null}
                      </div>
                    ) : (
                      <p className="muted output-hint">
                        Click <strong>Send</strong> or press <code>Cmd+Enter</code> to test this HTTP endpoint.
                      </p>
                    )}
                  </div>
                ) : scriptOut ? (
                  <div className="run-result">
                    <div className="result-meta">
                      <span className={scriptOut.status === "ok" ? "status-pill ok" : "status-pill err"}>
                        {scriptOut.status === "ok"
                          ? "Exit 0"
                          : scriptOut.status === "timeout"
                          ? "Timed out"
                          : `Exit ${scriptOut.exitCode ?? 1}`}
                      </span>
                      <span className="muted">{scriptOut.durationMs}ms</span>
                    </div>
                    <div className="out-label">stdout</div>
                    <pre className="out-pre">{scriptOut.stdout || "(no output)"}</pre>
                    {scriptOut.stderr ? (
                      <>
                        <div className="out-label err-text">stderr</div>
                        <pre className="out-pre err-pre">{scriptOut.stderr}</pre>
                      </>
                    ) : null}
                  </div>
                ) : (
                  <p className="muted output-hint">
                    Click <strong>Run</strong> or press <code>Cmd+Enter</code> to execute this snippet on Andromeda.
                  </p>
                )}
              </div>
            ) : null}

            {activeTab === "problems" ? (
              <div className="problems-panel">
                {diagnostics.length === 0 ? (
                  <div className="lint-clean">
                    <CheckCircle2 size={16} className="lint-ok-icon" />
                    <span>No syntax errors or lint warnings.</span>
                  </div>
                ) : (
                  <div className="diag-list">
                    {diagnostics.map((d, idx) => (
                      <button
                        key={`${d.rule}-${d.line}-${idx}`}
                        type="button"
                        className={d.severity === "error" ? "diag-item err" : "diag-item warn"}
                        onClick={() => jumpToLine(d.line)}
                      >
                        <div className="diag-head">
                          {d.severity === "error" ? (
                            <AlertCircle size={13} className="lint-err-icon" />
                          ) : (
                            <AlertTriangle size={13} className="lint-warn-icon" />
                          )}
                          <span className="diag-rule">{d.rule}</span>
                          <span className="diag-loc">
                            Line {d.line}:{d.column}
                          </span>
                        </div>
                        <p className="diag-msg">{d.message}</p>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : null}

            {activeTab === "runs" ? (
              <div className="history-list">
                <div className="live-banner">
                  <Radio size={12} className={sseConnected ? "live-dot" : undefined} />
                  <span>{sseConnected ? "Streaming live runs via SSE" : "Connecting to live stream..."}</span>
                </div>
                {runs.length === 0 ? (
                  <p className="muted">No runs recorded yet.</p>
                ) : (
                  runs.map((r) => (
                    <div key={r.id} className="history-item">
                      <div className="result-meta">
                        <span className={r.status === "ok" ? "status-pill ok" : "status-pill err"}>
                          {r.trigger === "http"
                            ? `${r.http_method ?? "HTTP"} ${r.http_status ?? ""}`
                            : r.status}
                        </span>
                        <span className="muted">{r.duration_ms}ms</span>
                        <span className="muted">{r.created_at}</span>
                      </div>
                      {r.stdout ? <pre className="out-pre out-pre-sm">{r.stdout}</pre> : null}
                      {r.stderr ? <pre className="out-pre out-pre-sm err-pre">{r.stderr}</pre> : null}
                    </div>
                  ))
                )}
              </div>
            ) : null}

            {activeTab === "revisions" ? (
              <div className="history-list">
                {revisions.map((rev) => {
                  const showingDiff = diffVersion === rev.version;
                  const diffLines = showingDiff ? computeLineDiff(rev.code, code) : [];
                  return (
                    <div key={rev.id} className="history-item">
                      <div className="result-meta">
                        <strong>v{rev.version}</strong>
                        <span className="muted">{rev.created_at}</span>
                        <button
                          type="button"
                          className="btn-ghost-sm"
                          onClick={() => setDiffVersion(showingDiff ? null : rev.version)}
                        >
                          <GitCompare size={11} /> {showingDiff ? "Hide diff" : "Diff"}
                        </button>
                        {isOwner ? (
                          <button
                            type="button"
                            className="btn-ghost-sm"
                            onClick={() => restoreRevision(rev.version)}
                          >
                            <RotateCcw size={11} /> Restore
                          </button>
                        ) : null}
                      </div>
                      {showingDiff ? (
                        <div className="diff-view">
                          {diffLines.map((dl, idx) => (
                            <div key={idx} className={`diff-line diff-${dl.type}`}>
                              <span className="diff-sign">
                                {dl.type === "add" ? "+" : dl.type === "del" ? "-" : " "}
                              </span>
                              <span>{dl.text || " "}</span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <pre className="out-pre out-pre-sm">
                          {rev.code.split("\n").slice(0, 5).join("\n")}
                        </pre>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : null}

            {activeTab === "settings" ? (
              <div className="settings-panel stack-form">
                <div className="runtime-section">
                  <div className="runtime-head">
                    <strong>JSX &amp; Import Map</strong>
                    {isOwner ? (
                      <button
                        type="button"
                        className="btn-ghost-sm"
                        onClick={() => {
                          setJsxEnabled(true);
                          setJsxImportSource("preact");
                          setImportEntries((prev) => {
                            const merged = [...prev];
                            for (const preset of PREACT_PRESET_IMPORTS) {
                              if (!merged.some((e) => e.key === preset.key)) {
                                merged.push({ ...preset });
                              }
                            }
                            return merged;
                          });
                        }}
                      >
                        + Preact JSX preset
                      </button>
                    ) : null}
                  </div>
                  <p className="field-hint">
                    Cantina generates <code>andromeda.json</code> automatically when running your snippet.
                  </p>
                  <label className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={jsxEnabled}
                      disabled={!isOwner}
                      onChange={(e) => setJsxEnabled((e.currentTarget as HTMLInputElement).checked)}
                    />
                    <span>Enable TSX / JSX syntax</span>
                  </label>
                  {jsxEnabled ? (
                    <label>
                      <span>JSX import source</span>
                      <input
                        type="text"
                        value={jsxImportSource}
                        readOnly={!isOwner}
                        placeholder="preact"
                        onInput={(e) => setJsxImportSource((e.currentTarget as HTMLInputElement).value)}
                      />
                    </label>
                  ) : null}

                  <div className="import-map-block">
                    <div className="runtime-head">
                      <span className="muted">Import map entries</span>
                      {isOwner ? (
                        <button
                          type="button"
                          className="btn-ghost-sm"
                          onClick={() => setImportEntries((prev) => [...prev, { key: "", url: "" }])}
                        >
                          + Add import
                        </button>
                      ) : null}
                    </div>
                    {importEntries.length === 0 ? (
                      <p className="field-hint">No custom imports configured.</p>
                    ) : (
                      <div className="import-rows">
                        {importEntries.map((entry, idx) => (
                          <div key={idx} className="import-row">
                            <input
                              type="text"
                              value={entry.key}
                              readOnly={!isOwner}
                              placeholder="preact"
                              aria-label="Import specifier"
                              onInput={(e) => {
                                const val = (e.currentTarget as HTMLInputElement).value;
                                setImportEntries((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, key: val } : item))
                                );
                              }}
                            />
                            <input
                              type="text"
                              value={entry.url}
                              readOnly={!isOwner}
                              placeholder="https://esm.sh/preact@10.29.8"
                              aria-label="Import URL"
                              onInput={(e) => {
                                const val = (e.currentTarget as HTMLInputElement).value;
                                setImportEntries((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, url: val } : item))
                                );
                              }}
                            />
                            {isOwner ? (
                              <button
                                type="button"
                                className="btn-ghost-sm"
                                title="Remove import"
                                onClick={() =>
                                  setImportEntries((prev) => prev.filter((_, i) => i !== idx))
                                }
                              >
                                <Trash2 size={12} />
                              </button>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {isOwner ? (
                  <>
                    <label>
                      <span>Slug</span>
                      <input
                        type="text"
                        value={slug}
                        onInput={(e) => setSlug((e.currentTarget as HTMLInputElement).value)}
                      />
                    </label>
                    <label>
                      <span>Tags (comma separated)</span>
                      <input
                        type="text"
                        value={tags}
                        placeholder="api, preact, crypto"
                        onInput={(e) => setTags((e.currentTarget as HTMLInputElement).value)}
                      />
                    </label>
                    <label>
                      <span>Description (Markdown)</span>
                      <textarea
                        rows={3}
                        value={description}
                        onInput={(e) => setDescription((e.currentTarget as HTMLTextAreaElement).value)}
                      />
                    </label>
                    <div className="form-actions">
                      <button type="button" className="btn-primary" onClick={saveSnippet} disabled={saving}>
                        {isPlayground ? "Publish snippet" : "Save runtime & settings"}
                      </button>
                      {!isPlayground ? (
                        <button type="button" className="btn-danger-sm" onClick={deleteSnippet}>
                          <Trash2 size={13} /> Delete snippet
                        </button>
                      ) : null}
                    </div>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
