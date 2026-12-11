#!/usr/bin/env node
/**
 * Static documentation builder and local preview server for BlindDrop.
 *
 * Single source of truth: reads the allowlisted Markdown pages in `guide/` and
 * renders either a static site (`node site/build.mjs`) or a live local server
 * (`node site/build.mjs --serve`). Requires only Node.js built-ins.
 */

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SITE_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SITE_DIR, "..");
const GUIDE_DIR = join(REPO_ROOT, "guide");
const ICON_SOURCE = join(REPO_ROOT, "desktop", "assets", "app.png");
const DEFAULT_OUT = join(SITE_DIR, "dist");

const REPO_URL = "https://github.com/IluvatarLabs/blinddrop";
const RELEASES_URL = `${REPO_URL}/releases/latest`;

/**
 * Exact allowlist of rendered user documentation pages, in editorial order.
 * A closed allowlist: only listed slugs are built or served.
 */
export const DOC_GROUPS = [
  {
    label: "Get started",
    description: "What BlindDrop does, how to install it, your first agent call, and how it compares.",
    slugs: ["overview", "install", "quick-start", "comparison"],
  },
  {
    label: "Guides",
    description: "Day-to-day workflows for services, agent apps, SDKs, vaults, OAuth, and BlindDrop Team.",
    slugs: [
      "services",
      "agent-apps",
      "programs-and-sdks",
      "unlocking-and-locking",
      "oauth",
      "backup-and-recovery",
      "team",
    ],
  },
  {
    label: "Reference",
    description: "Symptom-first fixes and exact MCP, CLI, settings, and limit tables.",
    slugs: ["troubleshooting", "reference"],
  },
];

export const DOC_META = {
  overview: {
    title: "Overview",
    summary: "How BlindDrop keeps API keys out of agent context, and where its security boundary ends.",
  },
  install: {
    title: "Install",
    summary: "Download the desktop app or optional CLI, and review current signing and platform status.",
  },
  "quick-start": {
    title: "Quick start",
    summary: "Create a vault, add a service, connect your agent app, and run your first authenticated call.",
  },
  comparison: {
    title: "How BlindDrop compares",
    summary: "Path-by-path comparison with 1Password, Sallyport, OneCLI, Infisical Agent Vault, Varlock, 1Claw, Composio, and sandboxes.",
  },
  services: {
    title: "Adding services",
    summary: "Bundled templates, testing connections, typed secrets, groups, .env import, and Custom definitions.",
  },
  "agent-apps": {
    title: "Connecting agent apps",
    summary: "Claude Code, Codex, Grok Build, Gemini CLI, other MCP hosts, plugins, and guard hooks.",
  },
  "programs-and-sdks": {
    title: "Programs and SDKs",
    summary: "Wrap scripts and official SDKs (including streaming) with run --app and run.",
  },
  "unlocking-and-locking": {
    title: "Unlocking, Touch ID, and locking",
    summary: "Multiple vaults, Passphrase / Touch ID / Without asking modes, and automatic locking.",
  },
  oauth: {
    title: "OAuth sign-ins",
    summary: "Browser PKCE consent with Save and connect, provider notes, token rotation, and CLI login.",
  },
  "backup-and-recovery": {
    title: "Vaults, backup, and recovery",
    summary: "Vault file locations, setup backups, fresh-install restore, passphrase changes, and Activity.",
  },
  team: {
    title: "BlindDrop Team",
    summary: "Run one team host that holds the team's keys, add and remove members, CI jobs, licenses and limits.",
  },
  troubleshooting: {
    title: "Troubleshooting",
    summary: "Fixes organized by error code and symptom.",
  },
  reference: {
    title: "Reference",
    summary: "MCP tools, all 27 error codes, CLI commands, settings fields, shortcuts, and limits.",
  },
};

export const DOC_SLUGS = DOC_GROUPS.flatMap((group) => group.slugs);
const DOC_SLUG_SET = new Set(DOC_SLUGS);

function escapeHtml(text) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** GitHub-compatible heading anchor slug. */
export function headingSlug(rawTitle, seen) {
  const plain = rawTitle
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[*_~]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  const base = plain || "section";
  if (!seen) return base;
  const count = seen.get(base) ?? 0;
  seen.set(base, count + 1);
  return count === 0 ? base : `${base}-${count}`;
}

export function stripLeadingH1(markdown) {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  if (!lines[0]?.startsWith("# ")) return lines.join("\n");
  const rest = lines.slice(1);
  if (rest[0]?.trim() === "") rest.shift();
  return rest.join("\n");
}

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|") && !trimmed.endsWith("\\|")) trimmed = trimmed.slice(0, -1);
  const cells = [];
  let current = "";
  for (let i = 0; i < trimmed.length; i += 1) {
    if (trimmed[i] === "\\" && trimmed[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (trimmed[i] === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += trimmed[i];
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableSeparator(line) {
  const cells = splitTableRow(line);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function tableAlignments(line) {
  return splitTableRow(line).map((cell) => {
    const left = cell.startsWith(":");
    const right = cell.endsWith(":");
    if (left && right) return "center";
    if (right) return "right";
    if (left) return "left";
    return null;
  });
}

function formatInline(text, ctx) {
  const tokens = [];
  const stash = (html) => {
    const id = `\u0000T${tokens.length}\u0000`;
    tokens.push(html);
    return id;
  };

  // 1. Protect inline code spans first so contents are never parsed as Markdown.
  let s = text.replace(/`([^`]+)`/g, (_m, code) => stash(`<code>${escapeHtml(code)}</code>`));

  // 2. Protect Markdown links `[label](target)` so URLs are never altered by emphasis rules.
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_m, rawLabel, rawHref) => {
    const labelHtml = formatInlinePlain(rawLabel);
    const resolved = resolveLink(rawHref, ctx);
    const external = /^https?:\/\//i.test(resolved);
    const attrs = external
      ? ` href="${escapeHtml(resolved)}" target="_blank" rel="noopener noreferrer"`
      : ` href="${escapeHtml(resolved)}"`;
    return stash(`<a${attrs}>${labelHtml}</a>`);
  });

  // 3. Format emphasis and escape plain text.
  s = formatInlinePlain(s);

  // 4. Restore protected spans (links may contain code placeholders, so run twice).
  for (let pass = 0; pass < 2; pass += 1) {
    s = s.replace(/\u0000T(\d+)\u0000/g, (_m, idx) => tokens[Number(idx)]);
  }
  return s;
}

function formatInlinePlain(text) {
  // Stash backslash-escaped punctuation by index so HTML escaping and emphasis
  // never collide with escaped characters such as `\*` or `\<`.
  const escaped = [];
  let s = text.replace(/\\([\\`*_{}[\]()#+\-.!|<>])/g, (_m, ch) => {
    const idx = escaped.length;
    escaped.push(escapeHtml(ch));
    return `\u0001E${idx}\u0001`;
  });
  s = escapeHtml(s);
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/~~([^~]+)~~/g, "<del>$1</del>");
  // Italic `*...*` without matching stray multiplication or glob asterisks.
  s = s.replace(/(^|[\s([{"'—–-])\*([^*\n]+?)\*(?=[\s.,;:!?)\]}"'—–-]|$)/g, "$1<em>$2</em>");
  s = s.replace(/\u0001E(\d+)\u0001/g, (_m, idx) => escaped[Number(idx)]);
  return s;
}

function resolveLink(href, ctx) {
  if (/^(https?:|mailto:)/i.test(href)) return href;
  if (href.startsWith("#")) {
    ctx.links.push({ from: ctx.slug, targetSlug: ctx.slug, anchor: href.slice(1), raw: href });
    return href;
  }
  const mdMatch = /^([a-z0-9-]+)\.md(?:#([a-z0-9-]+))?$/.exec(href);
  if (mdMatch) {
    const [, targetSlug, anchor] = mdMatch;
    ctx.links.push({ from: ctx.slug, targetSlug, anchor: anchor ?? null, raw: href });
    if (DOC_SLUG_SET.has(targetSlug)) {
      return `${ctx.relPrefix}${targetSlug}/${anchor ? `#${anchor}` : ""}`;
    }
    return href;
  }
  ctx.links.push({ from: ctx.slug, targetSlug: null, anchor: null, raw: href });
  return href;
}

const ALERT_TYPES = {
  NOTE: { cls: "note", label: "Note" },
  TIP: { cls: "tip", label: "Tip" },
  IMPORTANT: { cls: "important", label: "Important" },
  WARNING: { cls: "warning", label: "Warning" },
  CAUTION: { cls: "caution", label: "Caution" },
};

function renderBlocks(markdown, ctx) {
  const lines = markdown.split("\n");
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (line.trim() === "") {
      i += 1;
      continue;
    }

    // Fenced code block
    const fenceMatch = /^```([A-Za-z0-9_-]*)\s*$/.exec(line);
    if (fenceMatch) {
      const lang = fenceMatch[1] || "";
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      const codeText = codeLines.join("\n");
      const langAttr = lang ? ` class="language-${escapeHtml(lang)}"` : "";
      const langBadge = lang && lang !== "text"
        ? `<span class="code-lang">${escapeHtml(lang)}</span>`
        : "<span></span>";
      out.push(
        `<div class="code-block"><div class="code-head">${langBadge}` +
        `<button type="button" class="copy-btn" data-copy>Copy</button></div>` +
        `<pre><code${langAttr}>${escapeHtml(codeText)}</code></pre></div>`,
      );
      continue;
    }

    // Horizontal rule
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      out.push("<hr>");
      i += 1;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const rawTitle = headingMatch[2];
      const id = headingSlug(rawTitle, ctx.seenHeadings);
      const plainTitle = rawTitle
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/[*~]/g, "");
      if (level === 2 || level === 3) {
        ctx.headings.push({ level, id, title: plainTitle });
      }
      ctx.allHeadingIds.add(id);
      const renderedTitle = formatInline(rawTitle, ctx);
      out.push(
        `<h${level} id="${escapeHtml(id)}">${renderedTitle}` +
        `<a class="anchor" href="#${escapeHtml(id)}" aria-label="Link to ${escapeHtml(plainTitle)}">#</a>` +
        `</h${level}>`,
      );
      i += 1;
      continue;
    }

    // Blockquote / GitHub Alert
    if (/^>\s?/.test(line)) {
      const quoteLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i += 1;
      }
      const alertMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*$/.exec(quoteLines[0]?.trim() ?? "");
      if (alertMatch) {
        const meta = ALERT_TYPES[alertMatch[1]];
        const inner = renderBlocks(quoteLines.slice(1).join("\n"), ctx);
        out.push(
          `<div class="callout callout-${meta.cls}" role="note">` +
          `<div class="callout-title">${meta.label}</div>${inner}</div>`,
        );
      } else {
        const inner = renderBlocks(quoteLines.join("\n"), ctx);
        out.push(`<blockquote>${inner}</blockquote>`);
      }
      continue;
    }

    // Table
    if (line.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(line);
      const aligns = tableAlignments(lines[i + 1]);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() !== "" && lines[i].includes("|")) {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      const alignAttr = (idx) => (aligns[idx] ? ` style="text-align:${aligns[idx]}"` : "");
      const thead = `<thead><tr>${headers.map((h, idx) => `<th${alignAttr(idx)}>${formatInline(h, ctx)}</th>`).join("")}</tr></thead>`;
      const tbody = `<tbody>${rows.map((r) => `<tr>${headers.map((_, idx) => `<td${alignAttr(idx)}>${formatInline(r[idx] ?? "", ctx)}</td>`).join("")}</tr>`).join("")}</tbody>`;
      out.push(`<div class="table-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Lists (unordered or ordered, supporting nested sublists and continuation lines)
    const listMatch = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(line);
    if (listMatch) {
      const parsed = parseList(lines, i, listMatch[1].length, listMatch[2].endsWith("."), ctx);
      out.push(parsed.html);
      i = parsed.nextIndex;
      continue;
    }

    // Paragraph
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !/^```/.test(lines[i]) &&
      !/^#{1,6}\s/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^\s*([-*]|\d+\.)\s+/.test(lines[i]) &&
      !/^\s*([-*_])\1{2,}\s*$/.test(lines[i]) &&
      !(lines[i].includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
    ) {
      paraLines.push(lines[i].trim());
      i += 1;
    }
    out.push(`<p>${formatInline(paraLines.join(" "), ctx)}</p>`);
  }

  return out.join("\n");
}

function parseList(lines, startIndex, baseIndent, ordered, ctx) {
  const tag = ordered ? "ol" : "ul";
  const items = [];
  let startNum = 1;
  let i = startIndex;

  while (i < lines.length) {
    if (lines[i].trim() === "") {
      // Look ahead: stay in list only if next non-blank line is another item at >= baseIndent.
      let look = i + 1;
      while (look < lines.length && lines[look].trim() === "") look += 1;
      if (look >= lines.length) break;
      const nextMatch = /^(\s*)([-*]|\d+\.)\s+/.exec(lines[look]);
      if (nextMatch && nextMatch[1].length === baseIndent && nextMatch[2].endsWith(".") === ordered) {
        i = look;
        continue;
      }
      break;
    }

    const match = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
    if (!match || match[1].length !== baseIndent || match[2].endsWith(".") !== ordered) {
      break;
    }
    if (ordered && items.length === 0) {
      startNum = Number(match[2].slice(0, -1));
    }

    const itemTextParts = [match[3].trim()];
    const nestedParts = [];
    i += 1;

    while (i < lines.length) {
      if (lines[i].trim() === "") {
        // Check if followed by an indented block belonging to this item
        let look = i + 1;
        while (look < lines.length && lines[look].trim() === "") look += 1;
        if (look < lines.length) {
          const indentMatch = /^(\s+)\S/.exec(lines[look]);
          if (indentMatch && indentMatch[1].length > baseIndent) {
            i = look;
            continue;
          }
        }
        break;
      }

      const subListMatch = /^(\s*)([-*]|\d+\.)\s+(.*)$/.exec(lines[i]);
      if (subListMatch) {
        if (subListMatch[1].length > baseIndent) {
          const sub = parseList(lines, i, subListMatch[1].length, subListMatch[2].endsWith("."), ctx);
          nestedParts.push(sub.html);
          i = sub.nextIndex;
          continue;
        }
        break;
      }

      const contMatch = /^(\s+)(.*)$/.exec(lines[i]);
      if (contMatch && contMatch[1].length > baseIndent) {
        itemTextParts.push(contMatch[2].trim());
        i += 1;
        continue;
      }
      break;
    }

    const body = formatInline(itemTextParts.join(" "), ctx) + (nestedParts.length ? `\n${nestedParts.join("\n")}` : "");
    items.push(`<li>${body}</li>`);
  }

  const openTag = ordered && Number.isInteger(startNum) && startNum !== 1 ? `<ol start="${startNum}">` : `<${tag}>`;
  return { html: `${openTag}\n${items.join("\n")}\n</${tag}>`, nextIndex: i };
}

function renderSidebarNav(currentSlug, relPrefix) {
  return DOC_GROUPS.map((group) => {
    const items = group.slugs
      .map((slug) => {
        const active = slug === currentSlug;
        const meta = DOC_META[slug];
        return (
          `<li data-nav-item data-slug="${slug}" data-title="${escapeHtml(meta.title.toLowerCase())}">` +
          `<a href="${relPrefix}${slug}/"${active ? ' class="active" aria-current="page"' : ""}>${escapeHtml(meta.title)}</a>` +
          `</li>`
        );
      })
      .join("");
    return (
      `<section class="nav-group" data-nav-group>` +
      `<h2>${escapeHtml(group.label)}</h2><ul>${items}</ul>` +
      `</section>`
    );
  }).join("");
}

function pageShell({ title, description, currentSlug, relPrefix, bodyHtml, tocHtml, searchIndexJson }) {
  const navHtml = renderSidebarNav(currentSlug, relPrefix);
  const iconHref = `${relPrefix}assets/app.png`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="icon" type="image/png" href="${iconHref}">
<link rel="stylesheet" href="${relPrefix}styles.css">
<script>
(function () {
  try {
    var saved = localStorage.getItem("blinddrop-docs-theme");
    if (saved === "light" || saved === "dark") {
      document.documentElement.setAttribute("data-theme", saved);
    }
  } catch {}
})();
</script>
<!-- Google tag (gtag.js) -->
<script async src="https://www.googletagmanager.com/gtag/js?id=G-EPFQSSMR2R"></script>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('js', new Date());
  gtag('config', 'G-EPFQSSMR2R');
</script>
</head>
<body data-rel-prefix="${relPrefix}">
<header class="topbar">
  <div class="topbar-left">
    <a class="brand" href="${relPrefix}">
      <img src="${iconHref}" width="24" height="24" alt="" class="brand-icon">
      <span>BlindDrop</span>
    </a>
    <span class="topbar-sep" aria-hidden="true"></span>
    <a class="topbar-docs" href="${relPrefix}">Documentation</a>
  </div>
  <div class="topbar-right">
    <a class="topbar-link" href="${RELEASES_URL}" target="_blank" rel="noopener noreferrer">Download</a>
    <a class="topbar-link" href="${REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub</a>
    <button type="button" class="theme-btn" id="theme-toggle" aria-label="Switch color theme" title="Switch color theme">Theme</button>
  </div>
</header>

<details class="mobile-nav">
  <summary>Browse documentation</summary>
  <div class="mobile-nav-inner">
    <nav aria-label="Documentation">${navHtml}</nav>
  </div>
</details>

<div class="shell">
  <aside class="sidebar" aria-label="Documentation">
    <div class="search-wrap">
      <label class="sr-only" for="docs-search">Search documentation</label>
      <input type="search" id="docs-search" placeholder="Search docs (/)" autocomplete="off" spellcheck="false">
      <div class="search-results" id="search-results" hidden></div>
    </div>
    <nav class="nav-list" id="nav-list">${navHtml}</nav>
  </aside>

  <main class="content">
    ${bodyHtml}
  </main>

  ${tocHtml ? `<aside class="toc" aria-label="On this page">${tocHtml}</aside>` : ""}
</div>

<script id="docs-search-index" type="application/json">${searchIndexJson}</script>
<script src="${relPrefix}app.js" defer></script>
</body>
</html>
`;
}

function renderIndexPage(searchIndexJson) {
  const cards = DOC_GROUPS.map((group) => {
    const links = group.slugs
      .map((slug) => {
        const meta = DOC_META[slug];
        return (
          `<li><a class="card-link" href="./${slug}/">` +
          `<span class="card-link-title">${escapeHtml(meta.title)}</span>` +
          `<span class="card-link-sub">${escapeHtml(meta.summary)}</span>` +
          `</a></li>`
        );
      })
      .join("");
    return (
      `<section class="index-card">` +
      `<h2>${escapeHtml(group.label)}</h2>` +
      `<p class="index-card-desc">${escapeHtml(group.description)}</p>` +
      `<ul class="card-links">${links}</ul>` +
      `</section>`
    );
  }).join("");

  const bodyHtml = `
    <div class="index-wrap">
      <section class="hero">
        <p class="hero-kicker">BlindDrop documentation</p>
        <h1>API keys your agents can use, never read.</h1>
        <p class="hero-lead">Install the desktop app or CLI, store credentials in encrypted local vaults, and connect your coding agent.</p>
        <div class="hero-actions">
          <a class="btn btn-primary" href="./quick-start/">Quick start</a>
          <a class="btn" href="./overview/">Read the overview</a>
        </div>
      </section>
      <div class="index-grid">${cards}</div>
    </div>
  `;

  return pageShell({
    title: "Documentation — BlindDrop",
    description: "User guide and technical reference for BlindDrop.",
    currentSlug: null,
    relPrefix: "./",
    bodyHtml,
    tocHtml: "",
    searchIndexJson,
  });
}

function renderDocPage(doc, searchIndexJson) {
  const idx = DOC_SLUGS.indexOf(doc.slug);
  const prevSlug = idx > 0 ? DOC_SLUGS[idx - 1] : null;
  const nextSlug = idx < DOC_SLUGS.length - 1 ? DOC_SLUGS[idx + 1] : null;
  const editUrl = `${REPO_URL}/edit/main/guide/${doc.slug}.md`;

  const tocHtml = doc.headings.length > 0
    ? `<div class="toc-sticky"><p class="toc-label">On this page</p><nav aria-label="On this page"><ul>${
        doc.headings
          .map(
            (h) =>
              `<li class="toc-l${h.level}"><a href="#${escapeHtml(h.id)}">${escapeHtml(h.title)}</a></li>`,
          )
          .join("")
      }</ul></nav></div>`
    : "";

  const prevNextHtml = `
    <nav class="pager" aria-label="Previous and next pages">
      ${
        prevSlug
          ? `<a class="pager-card" href="../${prevSlug}/"><span class="pager-dir">Previous</span><span class="pager-title">${escapeHtml(DOC_META[prevSlug].title)}</span></a>`
          : "<span></span>"
      }
      ${
        nextSlug
          ? `<a class="pager-card pager-next" href="../${nextSlug}/"><span class="pager-dir">Next</span><span class="pager-title">${escapeHtml(DOC_META[nextSlug].title)}</span></a>`
          : ""
      }
    </nav>
  `;

  const bodyHtml = `
    <article class="article">
      <nav class="breadcrumb" aria-label="Breadcrumb">
        <a href="../">Docs</a>
        <span aria-hidden="true">/</span>
        <span>${escapeHtml(doc.title)}</span>
      </nav>
      <header class="article-head">
        <h1>${escapeHtml(doc.title)}</h1>
        <p class="article-summary">${escapeHtml(doc.summary)}</p>
        <div class="article-meta">
          <span>Source: <code>guide/${escapeHtml(doc.slug)}.md</code></span>
          <a href="${editUrl}" target="_blank" rel="noopener noreferrer">Edit on GitHub</a>
        </div>
      </header>
      <div class="prose">${doc.html}</div>
      ${prevNextHtml}
    </article>
  `;

  return pageShell({
    title: `${doc.title} — BlindDrop`,
    description: doc.summary,
    currentSlug: doc.slug,
    relPrefix: "../",
    bodyHtml,
    tocHtml,
    searchIndexJson,
  });
}

/** Compile all allowlisted Markdown pages and validate links, anchors, and syntax. */
export function compileDocs() {
  const errors = [];
  const docs = new Map();

  for (const slug of DOC_SLUGS) {
    const filePath = join(GUIDE_DIR, `${slug}.md`);
    if (!existsSync(filePath)) {
      errors.push(`Missing guide source: guide/${slug}.md`);
      continue;
    }
    const raw = readFileSync(filePath, "utf8");
    const body = stripLeadingH1(raw);
    const ctx = {
      slug,
      relPrefix: "../",
      seenHeadings: new Map(),
      headings: [],
      allHeadingIds: new Set(),
      links: [],
    };
    const html = renderBlocks(body, ctx);
    docs.set(slug, {
      slug,
      title: DOC_META[slug].title,
      summary: DOC_META[slug].summary,
      html,
      headings: ctx.headings,
      allHeadingIds: ctx.allHeadingIds,
      links: ctx.links,
    });
  }

  let verifiedLinks = 0;
  let verifiedAnchors = 0;

  for (const doc of docs.values()) {
    for (const link of doc.links) {
      if (!link.targetSlug || !DOC_SLUG_SET.has(link.targetSlug)) {
        errors.push(`Broken or non-allowlisted link in guide/${link.from}.md: ${link.raw}`);
        continue;
      }
      verifiedLinks += 1;
      if (link.anchor !== null) {
        const targetDoc = docs.get(link.targetSlug);
        if (!targetDoc || !targetDoc.allHeadingIds.has(link.anchor)) {
          errors.push(`Broken anchor in guide/${link.from}.md: ${link.raw}`);
        } else {
          verifiedAnchors += 1;
        }
      }
    }

    // Check rendered HTML outside <pre>/<code> for leaked raw Markdown syntax.
    const stripped = doc.html
      .replace(/<pre>[\s\S]*?<\/pre>/g, "")
      .replace(/<code>[\s\S]*?<\/code>/g, "");
    if (/[\u0000\u0001]/.test(doc.html)) {
      errors.push(`Internal placeholder leaked in guide/${doc.slug}.md`);
    }
    const syntaxChecks = [
      { re: /\*\*[^*]+\*\*/, label: "unrendered bold (**)" },
      { re: /```/, label: "unrendered code fence (```)" },
      { re: /\]\([^)]+\)/, label: "unrendered markdown link" },
      { re: /\[!(NOTE|TIP|WARNING|IMPORTANT|CAUTION)\]/, label: "unrendered GitHub alert" },
    ];
    for (const check of syntaxChecks) {
      if (check.re.test(stripped)) {
        errors.push(`Syntax leak in guide/${doc.slug}.md: ${check.label}`);
      }
    }
  }

  const searchIndex = DOC_SLUGS.map((slug) => {
    const doc = docs.get(slug);
    return {
      slug,
      title: doc.title,
      summary: doc.summary,
      headings: doc.headings.map((h) => ({ id: h.id, title: h.title })),
    };
  });
  const searchIndexJson = JSON.stringify(searchIndex).replace(/</g, "\\u003c");

  const pages = new Map();
  pages.set("", renderIndexPage(searchIndexJson));
  for (const doc of docs.values()) {
    pages.set(doc.slug, renderDocPage(doc, searchIndexJson));
  }

  return {
    docs,
    pages,
    searchIndexJson,
    errors,
    stats: {
      pages: docs.size,
      verifiedLinks,
      verifiedAnchors,
    },
  };
}

/**
 * Whether `outDir` may be emptied for a build: the default output, an absent or
 * empty directory, or a previous build (it holds the `.nojekyll` and
 * `search-index.json` this builder writes).
 */
function replaceable(outDir) {
  if (outDir === DEFAULT_OUT || !existsSync(outDir)) return true;
  if (!statSync(outDir).isDirectory()) return false;
  return readdirSync(outDir).length === 0 ||
    (existsSync(join(outDir, ".nojekyll")) && existsSync(join(outDir, "search-index.json")));
}

function writeStaticSite(outDir, compiled) {
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(join(outDir, "assets"), { recursive: true });
  writeFileSync(join(outDir, ".nojekyll"), "");
  writeFileSync(join(outDir, "index.html"), compiled.pages.get(""));
  writeFileSync(join(outDir, "search-index.json"), `${compiled.searchIndexJson}\n`);
  copyFileSync(join(SITE_DIR, "styles.css"), join(outDir, "styles.css"));
  copyFileSync(join(SITE_DIR, "app.js"), join(outDir, "app.js"));
  if (existsSync(ICON_SOURCE)) {
    copyFileSync(ICON_SOURCE, join(outDir, "assets", "app.png"));
  }
  for (const slug of DOC_SLUGS) {
    const dir = join(outDir, slug);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "index.html"), compiled.pages.get(slug));
  }
}

function startPreviewServer(port) {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${port}`);
    const pathname = url.pathname;

    if (pathname === "/styles.css") {
      res.writeHead(200, { "content-type": "text/css; charset=utf-8", "cache-control": "no-store" });
      res.end(readFileSync(join(SITE_DIR, "styles.css")));
      return;
    }
    if (pathname === "/app.js") {
      res.writeHead(200, { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-store" });
      res.end(readFileSync(join(SITE_DIR, "app.js")));
      return;
    }
    if (pathname === "/assets/app.png" && existsSync(ICON_SOURCE)) {
      res.writeHead(200, { "content-type": "image/png", "cache-control": "no-store" });
      res.end(readFileSync(ICON_SOURCE));
      return;
    }

    const compiled = compileDocs();
    if (compiled.errors.length > 0) {
      res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      res.end(`Documentation check failed:\n${compiled.errors.join("\n")}\n`);
      return;
    }

    if (pathname === "/search-index.json") {
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(compiled.searchIndexJson);
      return;
    }
    if (pathname === "/" || pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(compiled.pages.get(""));
      return;
    }

    const trimmed = pathname.replace(/^\/+|\/+$/g, "");
    const slug = trimmed.endsWith("/index.html") ? trimmed.slice(0, -"/index.html".length) : trimmed;
    if (DOC_SLUG_SET.has(slug)) {
      if (!pathname.endsWith("/") && !pathname.endsWith("/index.html")) {
        res.writeHead(302, { location: `/${slug}/` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
      res.end(compiled.pages.get(slug));
      return;
    }

    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("Not found\n");
  });

  server.listen(port, "127.0.0.1", () => {
    const addr = server.address();
    const actualPort = typeof addr === "object" && addr ? addr.port : port;
    process.stdout.write(`BlindDrop docs preview: http://127.0.0.1:${actualPort}/\n`);
  });
}

function parseArgs(argv) {
  const opts = { serve: false, check: false, port: 4173, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--serve") opts.serve = true;
    else if (arg === "--check") opts.check = true;
    else if (arg === "--port") {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 0 || value > 65535) {
        throw new Error("Invalid --port value");
      }
      opts.port = value;
    } else if (arg === "--out") {
      opts.out = resolve(argv[++i]);
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        "Usage: node site/build.mjs [--check] [--serve --port 4173] [--out DIR]\n",
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  return opts;
}

const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  }
})();
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const compiled = compileDocs();
  if (compiled.errors.length > 0) {
    for (const err of compiled.errors) process.stderr.write(`error: ${err}\n`);
    process.exit(1);
  }
  if (opts.check) {
    process.stdout.write(
      `docs check ok: ${compiled.stats.pages} pages, ` +
      `${compiled.stats.verifiedLinks} internal links, ` +
      `${compiled.stats.verifiedAnchors} anchors verified\n`,
    );
  } else if (opts.serve) {
    startPreviewServer(opts.port);
  } else {
    if (!replaceable(opts.out)) {
      process.stderr.write(
        `error: ${opts.out} is not empty and is not a previous build of this site; ` +
        "choose an empty or new directory for --out.\n",
      );
      process.exit(1);
    }
    writeStaticSite(opts.out, compiled);
    process.stdout.write(
      `built ${compiled.stats.pages + 1} pages to ${opts.out} ` +
      `(${compiled.stats.verifiedLinks} links, ${compiled.stats.verifiedAnchors} anchors verified)\n`,
    );
  }
}
