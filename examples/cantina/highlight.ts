// Zero-dependency TypeScript syntax highlighter matching tryandromeda.dev token classes.

const KEYWORDS = new Set([
  "as",
  "async",
  "await",
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "from",
  "function",
  "if",
  "implements",
  "import",
  "in",
  "instanceof",
  "interface",
  "let",
  "new",
  "null",
  "of",
  "private",
  "protected",
  "public",
  "readonly",
  "return",
  "static",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "type",
  "typeof",
  "undefined",
  "var",
  "void",
  "while",
  "yield",
]);

const BUILTIN_TYPES = new Set([
  "Array",
  "BigInt",
  "Boolean",
  "Date",
  "Error",
  "Headers",
  "Map",
  "Number",
  "Object",
  "Promise",
  "Record",
  "RegExp",
  "Request",
  "Response",
  "Set",
  "String",
  "Symbol",
  "Uint8Array",
  "URL",
  "URLSearchParams",
  "any",
  "bigint",
  "boolean",
  "never",
  "number",
  "object",
  "string",
  "unknown",
]);

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

const TOKEN_RE =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|`(?:\\[\s\S]|[^`\\])*`|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\b0x[0-9a-fA-F_]+\b|\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b|\b[A-Za-z_$][A-Za-z0-9_$]*\b)/g;

export function highlightTs(source: string): string {
  let out = "";
  let lastIndex = 0;
  TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(source)) !== null) {
    const start = match.index;
    const token = match[0];
    if (start > lastIndex) {
      out += escapeHtml(source.slice(lastIndex, start));
    }

    const first = token[0];
    let cls = "";
    if (first === "/" && (token[1] === "/" || token[1] === "*")) {
      cls = "syntax-comment";
    } else if (first === '"' || first === "'" || first === "`") {
      cls = "syntax-string";
    } else if (first >= "0" && first <= "9") {
      cls = "syntax-number";
    } else if (KEYWORDS.has(token)) {
      cls = "syntax-keyword";
    } else if (BUILTIN_TYPES.has(token) || (first >= "A" && first <= "Z" && /[a-z]/.test(token))) {
      cls = "syntax-type";
    } else {
      const nextChar = source[TOKEN_RE.lastIndex];
      const prevChar = start > 0 ? source[start - 1] : "";
      if (nextChar === "(") {
        cls = "syntax-function";
      } else if (prevChar === ".") {
        cls = "syntax-property";
      }
    }

    const escaped = escapeHtml(token);
    out += cls ? `<span class="${cls}">${escaped}</span>` : escaped;
    lastIndex = TOKEN_RE.lastIndex;
  }

  if (lastIndex < source.length) {
    out += escapeHtml(source.slice(lastIndex));
  }
  return out;
}
