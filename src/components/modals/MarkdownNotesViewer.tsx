import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

const MARKDOWN_PROXY_BASE = "https://icse-file-proxy2.bybro.workers.dev/file";

export type MarkdownViewerStatus = "loading" | "ready" | "error";

interface MarkdownNotesViewerProps {
  driveId: string;
  fileName: string;
  onStatusChange?: (status: MarkdownViewerStatus) => void;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * Protects LaTeX math blocks from Markdown emphasis/underscore parsing while
 * leaving fenced code blocks and inline code spans untouched.
 */
function prepareMarkdownForRender(raw: string): {
  markdown: string;
  mathItems: string[];
  mathPrefix: string;
} {
  const normalized = raw.replace(/\r\n?/g, "\n");

  let codePrefix = "MDCODETOKEN";
  while (normalized.includes(codePrefix)) codePrefix += "X";

  let mathPrefix = "MDMATHTOKEN";
  while (normalized.includes(mathPrefix)) mathPrefix += "X";

  const codeItems: string[] = [];
  const stashCode = (value: string) => {
    const idx = codeItems.push(value) - 1;
    return `${codePrefix}${idx}END`;
  };

  // 1. Temporarily stash fenced code blocks (``` or ~~~)
  let working = normalized.replace(
    /(^|\n)([ \t]*)(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\3[ \t]*(?=\n|$)|$)/g,
    (match, lead: string) => `${lead}${stashCode(match.slice(lead.length))}`
  );

  // 2. Temporarily stash inline code spans (`...`, ``...``)
  working = working.replace(
    /(?<!`)(`+)(?!`)([\s\S]*?)(?<!`)\1(?!`)/g,
    (match) => stashCode(match)
  );

  const mathItems: string[] = [];
  const stashMath = (value: string) => {
    const idx = mathItems.push(value) - 1;
    return `${mathPrefix}${idx}END`;
  };

  // 3. Stash display & inline LaTeX math before Marked parses Markdown
  working = working.replace(/(?<!\\)\$\$[\s\S]+?(?<!\\)\$\$/g, stashMath);
  working = working.replace(/\\\[[\s\S]+?\\\]/g, stashMath);
  working = working.replace(/\\\([\s\S]+?\\\)/g, stashMath);
  working = working.replace(
    /(?<!\\)\$(?!\s)(?:\\.|[^$\\\n])+?(?<!\s|\\)\$(?!\d)/g,
    stashMath
  );

  // 4. Restore code blocks & inline code for Marked
  if (codeItems.length > 0) {
    const codeRestoreRe = new RegExp(`${codePrefix}(\\d+)END`, "g");
    working = working.replace(
      codeRestoreRe,
      (_, index: string) => codeItems[Number(index)]
    );
  }

  return { markdown: working, mathItems, mathPrefix };
}

export default function MarkdownNotesViewer({
  driveId,
  fileName,
  onStatusChange,
}: MarkdownNotesViewerProps) {
  const [status, setStatus] = useState<MarkdownViewerStatus>("loading");
  const [markdownContent, setMarkdownContent] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");

  const onStatusChangeRef = useRef(onStatusChange);
  useEffect(() => {
    onStatusChangeRef.current = onStatusChange;
  }, [onStatusChange]);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    setStatus("loading");
    setMarkdownContent(null);
    setErrorMessage("");
    onStatusChangeRef.current?.("loading");

    fetch(`${MARKDOWN_PROXY_BASE}?id=${encodeURIComponent(driveId)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Failed to load Markdown (${response.status}).`);
        }
        return response.text();
      })
      .then((text) => {
        if (cancelled) return;
        setMarkdownContent(text);
        setStatus("ready");
        onStatusChangeRef.current?.("ready");
      })
      .catch((error: Error) => {
        if (cancelled || error.name === "AbortError") return;
        setErrorMessage(
          error.message || "Could not load Markdown study material."
        );
        setStatus("error");
        onStatusChangeRef.current?.("error");
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [driveId]);

  const markdownSrcDoc = useMemo(() => {
    if (markdownContent === null) return undefined;

    const prepared = prepareMarkdownForRender(markdownContent);
    const safePayloadJson = JSON.stringify(prepared)
      .replace(/</g, "\\u003c")
      .replace(/>/g, "\\u003e")
      .replace(/\u2028/g, "\\u2028")
      .replace(/\u2029/g, "\\u2029");

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(fileName)}</title>

  <link rel="stylesheet"
    href="[https://cdnjs.cloudflare.com/ajax/libs/github-markdown-css/5.8.1/github-markdown-light.min.css](https://cdnjs.cloudflare.com/ajax/libs/github-markdown-css/5.8.1/github-markdown-light.min.css)">
  <link rel="stylesheet"
    href="[https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.12.0/styles/github-dark.min.css](https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.12.0/styles/github-dark.min.css)">
  <link rel="stylesheet"
    href="[https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css](https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css)">

  <style>
  :root {
    color-scheme: dark;
  }

  html {
    background: #05070d !important;
    color: #f1f5f9;
  }

  body {
    box-sizing: border-box;
    max-width: 980px;
    min-width: 200px;
    margin: 0 auto;
    padding: 24px;
    background: #05070d !important;
    color: #f1f5f9 !important;
    font-family: "Plus Jakarta Sans", ui-sans-serif, system-ui, -apple-system, sans-serif;
  }

  .markdown-body {
    background: #05070d !important;
    color: #f1f5f9 !important;
    line-height: 1.65;
  }

  h1, h2, h3, h4, h5, h6,
  p, li, span, div, strong, em, label {
    color: inherit;
  }

  .markdown-body h1,
  .markdown-body h2 {
    border-bottom-color: #131826 !important;
  }

  a {
    color: #818cf8 !important;
  }

  .markdown-body table {
    display: block;
    width: max-content;
    max-width: 100%;
    overflow-x: auto;
  }

  table, th, td, hr {
    border-color: #131826 !important;
  }

  th {
    background: #080c16 !important;
    color: #f1f5f9 !important;
  }

  td {
    background: #05070d !important;
    color: #f1f5f9 !important;
  }

  blockquote {
    background: #080c16 !important;
    color: #cbd5e1 !important;
    border-left-color: #6366f1 !important;
    padding: 8px 16px;
    border-radius: 0 8px 8px 0;
  }

  .markdown-body pre {
    background: #080c16 !important;
    border: 1px solid #161d30 !important;
    border-radius: 10px !important;
    overflow-x: auto;
    padding: 14px 16px !important;
  }

  .markdown-body pre code,
  .markdown-body pre code.hljs {
    background: transparent !important;
    border: 0 !important;
    padding: 0 !important;
    color: #e2e8f0;
  }

  .markdown-body :not(pre) > code {
    background: #0d1322 !important;
    color: #e2e8f0 !important;
    border: 1px solid #1c253d !important;
    border-radius: 6px;
    padding: 0.15em 0.4em;
  }

  .markdown-body .task-list-item {
    list-style-type: none;
  }

  .markdown-body input[type="checkbox"] {
    accent-color: #6366f1;
    margin-right: 0.45em;
  }

  .markdown-body img,
  img {
    box-sizing: border-box !important;
    max-width: 100% !important;
    height: auto !important;
    background: #f1f5f9 !important;
    background-color: #f1f5f9 !important;
    padding: 10px !important;
    border-radius: 10px !important;
    border: 1px solid #1e293b !important;
    vertical-align: middle;
  }

  .markdown-body svg,
  svg,
  canvas,
  object,
  embed {
    box-sizing: border-box !important;
    max-width: 100% !important;
    background: #f1f5f9 !important;
    background-color: #f1f5f9 !important;
    padding: 10px !important;
    border-radius: 10px !important;
    border: 1px solid #1e293b !important;
  }

  .katex svg,
  .katex-display svg,
  .katex * svg {
    background: transparent !important;
    background-color: transparent !important;
    padding: 0 !important;
    border: 0 !important;
    border-radius: 0 !important;
  }

  .katex,
  .katex-display {
    color: #f1f5f9 !important;
  }

  .katex-display {
    overflow-x: auto;
    overflow-y: hidden;
  }

  @media (max-width: 600px) {
    body {
      padding: 12px;
    }
  }
  </style>
</head>
<body>
  <main id="md-content" class="markdown-body"></main>

  <script src="[https://cdnjs.cloudflare.com/ajax/libs/marked/18.4.2/lib/marked.umd.min.js](https://cdnjs.cloudflare.com/ajax/libs/marked/18.4.2/lib/marked.umd.min.js)"></script>
  <script src="[https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.5.1/purify.min.js](https://cdnjs.cloudflare.com/ajax/libs/dompurify/3.5.1/purify.min.js)"></script>
  <script src="[https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.12.0/highlight.min.js](https://cdnjs.cloudflare.com/ajax/libs/highlight.js/11.12.0/highlight.min.js)"></script>
  <script src="[https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.js](https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.js)"></script>
  <script src="[https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/contrib/auto-render.min.js](https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/contrib/auto-render.min.js)"></script>

  <script>
  (function () {
    const payload = ${safePayloadJson};
    const main = document.getElementById("md-content");

    if (window.marked && typeof window.marked.parse === "function" && window.DOMPurify) {
      try {
        const rendered = window.marked.parse(payload.markdown, {
          gfm: true,
          breaks: false,
          async: false
        });
        main.innerHTML = window.DOMPurify.sanitize(rendered);
      } catch (err) {
        console.error("Markdown render failed:", err);
        main.style.whiteSpace = "pre-wrap";
        main.textContent = payload.markdown;
      }
    } else {
      console.warn("Markdown libraries failed to load:", {
        marked: Boolean(window.marked),
        DOMPurify: Boolean(window.DOMPurify)
      });
      main.style.whiteSpace = "pre-wrap";
      main.textContent = payload.markdown;
    }

    // Restore protected LaTeX math directly into text nodes
    if (payload.mathItems.length > 0) {
      const tokenRe = new RegExp(payload.mathPrefix + "(\\d+)END", "g");
      const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      let node;
      while ((node = walker.nextNode())) {
        if (node.nodeValue && node.nodeValue.includes(payload.mathPrefix)) {
          textNodes.push(node);
        }
      }
      textNodes.forEach(function (tNode) {
        tNode.nodeValue = tNode.nodeValue.replace(tokenRe, function (_, idx) {
          return payload.mathItems[Number(idx)];
        });
      });
    }

    // Auto-assign heading IDs so #section anchor links work inside the iframe
    const usedIds = new Map();
    main.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach(function (heading) {
      if (heading.id) return;
      const base = (heading.textContent || "")
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9\\s-]/g, "")
        .replace(/\\s+/g, "-")
        .replace(/-+/g, "-");
      if (!base) return;
      const count = usedIds.get(base) || 0;
      usedIds.set(base, count + 1);
      heading.id = count === 0 ? base : base + "-" + count;
    });

    // Open external links in a new tab safely
    main.querySelectorAll("a[href]").forEach(function (anchor) {
      const href = (anchor.getAttribute("href") || "").toLowerCase();
      if (href.startsWith("https://") || href.startsWith("http://")) {
        anchor.setAttribute("target", "_blank");
        anchor.setAttribute("rel", "noopener noreferrer");
      }
    });

    // Syntax highlight fenced code blocks
    if (window.hljs) {
      main.querySelectorAll("pre code").forEach(function (block) {
        window.hljs.highlightElement(block);
      });
    }

    // Render KaTeX formulas
    if (window.renderMathInElement) {
      window.renderMathInElement(main, {
        delimiters: [
          { left: "$$", right: "$$", display: true },
          { left: "\\\\[", right: "\\\\]", display: true },
          { left: "\\\\(", right: "\\\\)", display: false },
          { left: "$", right: "$", display: false }
        ],
        throwOnError: false
      });
    }
  })();
  </script>
</body>
</html>`;
  }, [markdownContent, fileName]);

  if (status === "loading") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-400">
        <Loader2 className="h-6 w-6 animate-spin text-accent-indigo-soft"/>
        <p className="text-sm">Loading preview…</p>
      </div>
    );
  }

  if (status === "error" || !markdownSrcDoc) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-slate-400">
        <AlertTriangle className="h-6 w-6 text-danger"/>
        <p className="text-sm">
          {errorMessage || "Could not load Markdown study material."}
        </p>
      </div>
    );
  }

  return (
    <iframe
      srcDoc={markdownSrcDoc}
      title={fileName}
      className="h-full w-full border-0 bg-[#05070d]"
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
    />
  );
}