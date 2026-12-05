// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A small CommonMark-ish subset. Raw HTML is always escaped, so output is safe for dangerouslySetInnerHTML.
// No tables or reference-style links.

// Nova: regex replace mangles text after non-ASCII chars, so use string replaceAll
function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeAttr(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// Only these schemes may appear in href/src (blocks javascript: and data: XSS). Scheme-less URLs pass.
const URL_SCHEME = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;
const ALLOWED_SCHEMES = ["http", "https", "mailto", "ftp"];

/** The URL if its scheme is safe to emit, otherwise `null`. */
function safeUrl(url: string): string | null {
  // Anchored, so unaffected by Nova's byte-offset regex indices
  const scheme = url.match(URL_SCHEME);
  if (scheme === null) return url;
  return ALLOWED_SCHEMES.includes(scheme[1].toLowerCase()) ? url : null;
}

/** Text as code points, the only form safe to index. */
type Chars = string[];

// Characters that can start inline markup
const INLINE_SPECIALS = "`![*_~\\";

const ESCAPABLE = "`*_~[]()!\\";

function isWordChar(ch: string | undefined): boolean {
  if (ch === undefined) return false;
  return (ch >= "a" && ch <= "z") || (ch >= "A" && ch <= "Z") ||
    (ch >= "0" && ch <= "9");
}

function join(chars: Chars, from: number, to: number): string {
  return chars.slice(from, to).join("");
}

/** First index of the single code point `needle` at/after `from`, else -1. */
function indexOfChar(chars: Chars, needle: string, from: number): number {
  for (let i = from; i < chars.length; i++) {
    if (chars[i] === needle) return i;
  }
  return -1;
}

/** First index of the two-code-point run `a`+`b` at/after `from`, else -1. */
function indexOfPair(
  chars: Chars,
  a: string,
  b: string,
  from: number,
): number {
  for (let i = from; i + 1 < chars.length; i++) {
    if (chars[i] === a && chars[i + 1] === b) return i;
  }
  return -1;
}

interface InlineToken {
  html: string;
  /** Index just past the consumed markup. */
  next: number;
}

/** `[label](href "title")`, or `![alt](src "title")` when `isImage`. */
function scanLink(
  chars: Chars,
  start: number,
  isImage: boolean,
): InlineToken | null {
  const labelStart = start + (isImage ? 2 : 1);
  const labelEnd = indexOfChar(chars, "]", labelStart);
  if (labelEnd < 0 || chars[labelEnd + 1] !== "(") return null;
  // A link needs a label; an image's alt text may be empty.
  if (!isImage && labelEnd === labelStart) return null;

  const targetEnd = indexOfChar(chars, ")", labelEnd + 2);
  if (targetEnd < 0) return null;

  let cut = labelEnd + 2;
  while (cut < targetEnd && chars[cut] !== " " && chars[cut] !== "\t") cut++;
  const href = join(chars, labelEnd + 2, cut);
  if (!href) return null;

  // Anything after the URL must be a quoted title, otherwise it's literal text
  let titleStart = cut;
  while (
    titleStart < targetEnd &&
    (chars[titleStart] === " " || chars[titleStart] === "\t")
  ) titleStart++;
  let title = "";
  if (titleStart < targetEnd) {
    if (
      chars[titleStart] !== '"' || chars[targetEnd - 1] !== '"' ||
      targetEnd - 1 <= titleStart
    ) return null;
    title = join(chars, titleStart + 1, targetEnd - 1);
  }

  const label = join(chars, labelStart, labelEnd);
  const titleAttr = title ? ` title="${escapeAttr(title)}"` : "";
  const target = safeUrl(href);
  // Blocked scheme: keep only the label
  const html = target === null ?
    (isImage ? escapeHtml(label) : renderInline(label)) :
    isImage ?
    `<img src="${escapeAttr(target)}" alt="${escapeAttr(label)}"${titleAttr} />` :
    `<a href="${escapeAttr(target)}"${titleAttr}>${renderInline(label)}</a>`;
  return { html, next: targetEnd + 1 };
}

/** A `delim`-wrapped span such as `**bold**`, rendered as `<tag>`. */
function scanDelimited(
  chars: Chars,
  start: number,
  delim: string,
  tag: string,
): InlineToken | null {
  // `delim` is ASCII, so indexing it is safe
  const width = delim.length;
  const innerStart = start + width;
  const close = width === 1 ?
    indexOfChar(chars, delim, innerStart) :
    indexOfPair(chars, delim[0], delim[1], innerStart);
  if (close < 0 || close === innerStart) return null;
  // `_` inside a word (snake_case) is literal
  if (delim[0] === "_") {
    if (isWordChar(chars[start - 1])) return null;
    if (isWordChar(chars[close + width])) return null;
  }
  return {
    html: `<${tag}>${renderInline(join(chars, innerStart, close))}</${tag}>`,
    next: close + width,
  };
}

/** Markup starting at `i`, or `null` if that code point is just text. */
function scanToken(chars: Chars, i: number): InlineToken | null {
  const ch = chars[i];

  if (ch === "\\") {
    const escaped = chars[i + 1];
    if (escaped !== undefined && ESCAPABLE.includes(escaped)) {
      return { html: escapeHtml(escaped), next: i + 2 };
    }
    return null;
  }

  if (ch === "`") {
    const close = indexOfChar(chars, "`", i + 1);
    if (close > i + 1) {
      return {
        html: `<code>${escapeHtml(join(chars, i + 1, close))}</code>`,
        next: close + 1,
      };
    }
    return null;
  }

  if (ch === "!") return chars[i + 1] === "[" ? scanLink(chars, i, true) : null;
  if (ch === "[") return scanLink(chars, i, false);

  if (ch === "*") {
    return chars[i + 1] === "*" ?
      scanDelimited(chars, i, "**", "strong") :
      scanDelimited(chars, i, "*", "em");
  }
  if (ch === "_") {
    return chars[i + 1] === "_" ?
      scanDelimited(chars, i, "__", "strong") :
      scanDelimited(chars, i, "_", "em");
  }
  if (ch === "~" && chars[i + 1] === "~") {
    return scanDelimited(chars, i, "~~", "del");
  }
  return null;
}

function renderInline(text: string): string {
  const chars = Array.from(text);
  let out = "";
  let plainStart = 0;
  let i = 0;

  while (i < chars.length) {
    if (!INLINE_SPECIALS.includes(chars[i])) {
      i++;
      continue;
    }
    const token = scanToken(chars, i);
    if (token === null) {
      i++;
      continue;
    }
    // Escape plain runs in one go to avoid double-escaping
    if (i > plainStart) out += escapeHtml(join(chars, plainStart, i));
    out += token.html;
    i = token.next;
    plainStart = i;
  }

  if (plainStart < chars.length) {
    out += escapeHtml(join(chars, plainStart, chars.length));
  }
  return out;
}

const FENCE_OPEN = /^```(\w*)\s*$/;
const FENCE_CLOSE = /^```\s*$/;
const HR = /^(-{3,}|\*{3,}|_{3,})\s*$/;
const HEADER = /^(#{1,6})\s+(.*)$/;
const BLOCKQUOTE = /^>\s?/;
const UL_ITEM = /^[-*+]\s+/;
const OL_ITEM = /^\d+\.\s+/;

function isSpecialLine(line: string): boolean {
  return (
    FENCE_OPEN.test(line) ||
    HR.test(line.trim()) ||
    HEADER.test(line) ||
    BLOCKQUOTE.test(line) ||
    UL_ITEM.test(line) ||
    OL_ITEM.test(line)
  );
}

/** Render markdown to HTML that is safe to use as `dangerouslySetInnerHTML`. */
export function renderMarkdown(text: string): string {
  const lines = text.replaceAll("\r\n", "\n").split("\n");
  const out: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trim() === "") {
      i++;
      continue;
    }

    const fenceMatch = line.match(FENCE_OPEN);
    if (fenceMatch) {
      const lang = fenceMatch[1];
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !FENCE_CLOSE.test(lines[i])) {
        codeLines.push(lines[i]);
        i++;
      }
      i++; // skip closing fence (or EOF if unterminated)
      const langAttr = lang ? ` class="language-${escapeAttr(lang)}"` : "";
      out.push(`<pre><code${langAttr}>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
      continue;
    }

    if (HR.test(line.trim())) {
      out.push("<hr />");
      i++;
      continue;
    }

    const headerMatch = line.match(HEADER);
    if (headerMatch) {
      const level = headerMatch[1].length;
      out.push(`<h${level}>${renderInline(headerMatch[2].trim())}</h${level}>`);
      i++;
      continue;
    }

    if (BLOCKQUOTE.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && BLOCKQUOTE.test(lines[i])) {
        quoteLines.push(lines[i].replace(BLOCKQUOTE, ""));
        i++;
      }
      out.push(`<blockquote>${renderMarkdown(quoteLines.join("\n"))}</blockquote>`);
      continue;
    }

    if (UL_ITEM.test(line)) {
      const items: string[] = [];
      while (i < lines.length && UL_ITEM.test(lines[i])) {
        items.push(lines[i].replace(UL_ITEM, ""));
        i++;
      }
      out.push(`<ul>${items.map((it) => `<li>${renderInline(it)}</li>`).join("")}</ul>`);
      continue;
    }

    if (OL_ITEM.test(line)) {
      const items: string[] = [];
      while (i < lines.length && OL_ITEM.test(lines[i])) {
        items.push(lines[i].replace(OL_ITEM, ""));
        i++;
      }
      out.push(`<ol>${items.map((it) => `<li>${renderInline(it)}</li>`).join("")}</ol>`);
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length && lines[i].trim() !== "" && !isSpecialLine(lines[i])) {
      paraLines.push(lines[i]);
      i++;
    }
    out.push(`<p>${renderInline(paraLines.join(" "))}</p>`);
  }

  return out.join("\n");
}
