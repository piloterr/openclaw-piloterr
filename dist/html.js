// A small, dependency-free HTML to Markdown converter for the pages Piloterr returns.
// It keeps headings, paragraphs, lists, links, emphasis, code and table rows, and drops
// scripts, styles and other non-content elements.
const TOKEN_RE = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<![^>]*>|<\?[\s\S]*?\?>|<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)((?:\s+[^\s"'>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|[^<]+|</g;
const ATTR_RE = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
const SKIPPED = new Set([
    "script",
    "style",
    "noscript",
    "template",
    "svg",
    "math",
    "iframe",
    "object",
    "canvas",
    "select",
    "button",
    "head",
]);
const VOID = new Set([
    "area",
    "base",
    "br",
    "col",
    "embed",
    "hr",
    "img",
    "input",
    "link",
    "meta",
    "source",
    "track",
    "wbr",
]);
const BLOCKS = new Set([
    "address",
    "article",
    "aside",
    "blockquote",
    "body",
    "dd",
    "details",
    "dialog",
    "div",
    "dl",
    "dt",
    "fieldset",
    "figcaption",
    "figure",
    "footer",
    "form",
    "header",
    "html",
    "main",
    "nav",
    "ol",
    "p",
    "section",
    "summary",
    "table",
    "tbody",
    "tfoot",
    "thead",
    "ul",
]);
const INLINE_WRAPPERS = {
    b: "**",
    strong: "**",
    em: "_",
    i: "_",
    code: "`",
};
const NAMED_ENTITIES = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    copy: "©",
    reg: "®",
    trade: "™",
    hellip: "…",
    mdash: "—",
    ndash: "–",
    lsquo: "‘",
    rsquo: "’",
    ldquo: "“",
    rdquo: "”",
    laquo: "«",
    raquo: "»",
    middot: "·",
    bull: "•",
    euro: "€",
    pound: "£",
    yen: "¥",
    cent: "¢",
    deg: "°",
    times: "×",
};
export function decodeEntities(text) {
    return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body) => {
        if (body[0] === "#") {
            const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
            if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) {
                return match;
            }
            try {
                return String.fromCodePoint(code);
            }
            catch {
                return match;
            }
        }
        return NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()] ?? match;
    });
}
function parseAttributes(source) {
    const attributes = {};
    for (const match of source.matchAll(ATTR_RE)) {
        const name = match[1]?.toLowerCase();
        if (name) {
            attributes[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
        }
    }
    return attributes;
}
function tokenize(html) {
    const tokens = [];
    for (const match of html.matchAll(TOKEN_RE)) {
        const raw = match[0];
        if (match[2]) {
            const tag = match[2].toLowerCase();
            if (match[1]) {
                tokens.push({ kind: "close", tag });
            }
            else {
                tokens.push({ kind: "open", tag, attrs: match[3] ?? "", selfClosing: match[4] === "/" });
            }
        }
        else if (raw === "<") {
            tokens.push({ kind: "text", text: "<" });
        }
        else if (raw[0] !== "<") {
            tokens.push({ kind: "text", text: raw });
        }
    }
    return tokens;
}
/** The token range of the first <main> element, or of the only <article>, else everything. */
function mainContentRange(tokens) {
    for (const tag of ["main", "article"]) {
        const starts = tokens
            .map((token, index) => (token.kind === "open" && token.tag === tag ? index : -1))
            .filter((index) => index >= 0);
        if (starts.length === 0 || (tag === "article" && starts.length > 1)) {
            continue;
        }
        const start = starts[0];
        let depth = 0;
        for (let index = start; index < tokens.length; index += 1) {
            const token = tokens[index];
            if (token.kind === "open" && token.tag === tag) {
                depth += 1;
            }
            else if (token.kind === "close" && token.tag === tag) {
                depth -= 1;
                if (depth === 0) {
                    return [start, index + 1];
                }
            }
        }
        return [start, tokens.length];
    }
    return [0, tokens.length];
}
function resolveHref(href, baseUrl) {
    if (!href) {
        return undefined;
    }
    try {
        const url = baseUrl ? new URL(href, baseUrl) : new URL(href);
        return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
    }
    catch {
        return undefined;
    }
}
export function htmlToMarkdown(html, options = {}) {
    const tokens = tokenize(html);
    let title = "";
    for (let index = 0; index < tokens.length; index += 1) {
        const token = tokens[index];
        if (token.kind === "open" && token.tag === "title") {
            const parts = [];
            for (let next = index + 1; next < tokens.length; next += 1) {
                const inner = tokens[next];
                if (inner.kind === "close" && inner.tag === "title") {
                    break;
                }
                if (inner.kind === "text") {
                    parts.push(inner.text);
                }
            }
            title = decodeEntities(parts.join("")).replace(/\s+/g, " ").trim();
            break;
        }
    }
    const [start, end] = options.onlyMainContent ? mainContentRange(tokens) : [0, tokens.length];
    // Inline wrappers (links, emphasis, code) render into their own buffer.
    const buffers = [""];
    const wrappers = [];
    const lists = [];
    let skipDepth = 0;
    let skipTag = "";
    let preDepth = 0;
    const write = (text) => {
        buffers[buffers.length - 1] += text;
    };
    const block = (separator = "\n\n") => write(separator);
    for (let index = start; index < end; index += 1) {
        const token = tokens[index];
        if (skipDepth > 0) {
            if (token.kind === "open" && token.tag === skipTag && !token.selfClosing) {
                skipDepth += 1;
            }
            else if (token.kind === "close" && token.tag === skipTag) {
                skipDepth -= 1;
            }
            continue;
        }
        if (token.kind === "text") {
            const text = decodeEntities(token.text);
            if (preDepth > 0) {
                write(text);
            }
            else {
                write(text.replace(/[\s ]+/g, " "));
            }
            continue;
        }
        const tag = token.tag;
        if (token.kind === "open") {
            if (SKIPPED.has(tag)) {
                if (!token.selfClosing) {
                    skipDepth = 1;
                    skipTag = tag;
                }
                continue;
            }
            if (tag === "title") {
                // Read separately; never part of the body text.
                skipDepth = 1;
                skipTag = "title";
                continue;
            }
            const attrs = parseAttributes(token.attrs);
            if (attrs.hidden !== undefined || attrs["aria-hidden"] === "true") {
                if (!token.selfClosing && !VOID.has(tag)) {
                    skipDepth = 1;
                    skipTag = tag;
                }
                continue;
            }
            if (/^h[1-6]$/.test(tag)) {
                block();
                write(`${"#".repeat(Number(tag[1]))} `);
            }
            else if (tag === "br") {
                write("\n");
            }
            else if (tag === "hr") {
                block("\n\n---\n\n");
            }
            else if (tag === "pre") {
                preDepth += 1;
                block("\n\n```\n");
            }
            else if (tag === "ul" || tag === "ol") {
                lists.push({ ordered: tag === "ol", counter: 0 });
                block("\n");
            }
            else if (tag === "li") {
                const list = lists[lists.length - 1];
                const indent = "  ".repeat(Math.max(0, lists.length - 1));
                if (list?.ordered) {
                    list.counter += 1;
                    write(`\n${indent}${list.counter}. `);
                }
                else {
                    write(`\n${indent}- `);
                }
            }
            else if (tag === "tr") {
                write("\n");
            }
            else if (tag === "td" || tag === "th") {
                write(" | ");
            }
            else if (tag === "blockquote") {
                block("\n\n> ");
            }
            else if (tag === "a") {
                wrappers.push({ tag, href: resolveHref(attrs.href, options.baseUrl) });
                buffers.push("");
            }
            else if (tag in INLINE_WRAPPERS && preDepth === 0) {
                wrappers.push({ tag });
                buffers.push("");
            }
            else if (BLOCKS.has(tag)) {
                // Inside a list item, paragraphs and divs flow into the item's line.
                block(lists.length > 0 ? " " : tag === "p" ? "\n\n" : "\n");
            }
            continue;
        }
        // Closing tags.
        if (/^h[1-6]$/.test(tag) || tag === "blockquote" || (tag === "p" && lists.length === 0)) {
            block();
        }
        else if (tag === "pre") {
            preDepth = Math.max(0, preDepth - 1);
            write("\n```\n\n");
        }
        else if (tag === "ul" || tag === "ol") {
            lists.pop();
            block("\n");
        }
        else if (tag === "a" || tag in INLINE_WRAPPERS) {
            const open = wrappers[wrappers.length - 1];
            if (open?.tag !== tag) {
                continue;
            }
            wrappers.pop();
            const inner = (buffers.pop() ?? "").replace(/\s+/g, " ").trim();
            if (!inner) {
                continue;
            }
            if (tag === "a") {
                write(open.href ? ` [${inner}](${open.href}) ` : ` ${inner} `);
            }
            else {
                const marker = INLINE_WRAPPERS[tag];
                write(` ${marker}${inner}${marker} `);
            }
        }
        else if (tag === "tr" || (BLOCKS.has(tag) && lists.length === 0)) {
            write("\n");
        }
        else if (BLOCKS.has(tag)) {
            write(" ");
        }
    }
    // Close wrappers left open by malformed HTML.
    while (buffers.length > 1) {
        const inner = buffers.pop() ?? "";
        buffers[buffers.length - 1] += inner;
    }
    return { title, markdown: tidy(buffers[0] ?? "") };
}
function tidy(text) {
    const lines = text.split("\n");
    const out = [];
    let inFence = false;
    for (const line of lines) {
        if (line.trim() === "```") {
            inFence = !inFence;
            out.push("```");
            continue;
        }
        if (inFence) {
            out.push(line.replace(/\s+$/, ""));
            continue;
        }
        const listIndent = /^(\s*)(?:[-*]|\d+\.) /.exec(line)?.[1] ?? "";
        const cleaned = listIndent +
            line
                .replace(/[ \t]+/g, " ")
                .replace(/ ([,.;:!?)])/g, "$1")
                .replace(/\( /g, "(")
                .trim();
        out.push(cleaned === "|" ? "" : cleaned.replace(/^\| /, "").replace(/ \|$/, ""));
    }
    return out
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .replace(/^\s*(?:[-*]|\d+\.)\s*$/gm, "")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}
/** Plain text from the Markdown produced above. */
export function markdownToText(markdown) {
    return markdown
        .replace(/^```.*$/gm, "")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/^#{1,6} /gm, "")
        .replace(/^> /gm, "")
        .replace(/(\*\*|__)(.+?)\1/g, "$2")
        .replace(/(^|\s)_(.+?)_(?=\s|$|[,.;:!?])/g, "$1$2")
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}
export function looksLikeHtml(text) {
    return /<(?:!doctype|html|head|body|div|p|span|a|h[1-6]|table|ul|ol|main|article|section)\b/i.test(text.slice(0, 20_000));
}
