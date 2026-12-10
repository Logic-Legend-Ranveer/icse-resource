import { useEffect, useMemo, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";

const HTML_PROXY_BASE = "https://icse-file-proxy2.bybro.workers.dev/file";

export type HtmlViewerStatus = "loading" | "ready" | "error";

interface HtmlNotesViewerProps {
  driveId: string;
  fileName: string;
  onStatusChange?: (status: HtmlViewerStatus) => void;
}

export default function HtmlNotesViewer({
  driveId,
  fileName,
  onStatusChange,
}: HtmlNotesViewerProps) {
  const [status, setStatus] = useState<HtmlViewerStatus>("loading");
  const [htmlContent, setHtmlContent] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();

    setStatus("loading");
    setHtmlContent(null);
    setErrorMessage("");
    onStatusChange?.("loading");

    fetch(`${HTML_PROXY_BASE}?id=${encodeURIComponent(driveId)}`, {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) {
          throw new Error(`Failed to load HTML (${response.status}).`);
        }
        return response.text();
      })
      .then((html) => {
        if (cancelled) return;
        setHtmlContent(html);
        setStatus("ready");
        onStatusChange?.("ready");
      })
      .catch((error: Error) => {
        if (cancelled || error.name === "AbortError") return;
        setErrorMessage(error.message || "Could not load HTML study material.");
        setStatus("error");
        onStatusChange?.("error");
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [driveId, onStatusChange]);

  const htmlSrcDoc = useMemo(() => {
    if (!htmlContent) return undefined;

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Study Notes</title>

  <link rel="stylesheet"
    href="https://cdnjs.cloudflare.com/ajax/libs/github-markdown-css/5.8.1/github-markdown-light.min.css">

  <link rel="stylesheet"
    href="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.css">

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
  }

  h1, h2, h3, h4, h5, h6,
  p, li, span, div, strong, em, label {
    color: inherit;
  }

  a {
    color: #818cf8 !important;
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

  pre, code {
    background: #080c16 !important;
    color: #f1f5f9 !important;
    border-color: #161d30 !important;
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

  [style*="color: #000"],
  [style*="color:#000"],
  [style*="color: black"],
  [style*="color:black"],
  [style*="color: rgb(0, 0, 0)"],
  [style*="color:rgb(0,0,0)"],
  font[color="black"],
  font[color="#000000"],
  font[color="#000"] {
    color: #f1f5f9 !important;
  }

  pre {
    overflow-x: auto;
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
  <main class="markdown-body">${htmlContent}</main>

  <script defer
    src="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/katex.min.js"></script>

  <script defer
    src="https://cdn.jsdelivr.net/npm/katex@0.16.22/dist/contrib/auto-render.min.js"
    onload="renderMathInElement(document.querySelector('main'), {
      delimiters: [
        {left: '$$', right: '$$', display: true},
        {left: '\\\\[', right: '\\\\]', display: true},
        {left: '\\\\(', right: '\\\\)', display: false}
      ],
      throwOnError: false
    });"></script>
</body>
</html>`;
  }, [htmlContent]);

  if (status === "loading") {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-400">
        <Loader2 className="h-6 w-6 animate-spin text-accent-indigo-soft" />
        <p className="text-sm">Loading preview…</p>
      </div>
    );
  }

  if (status === "error" || !htmlSrcDoc) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-slate-400">
        <AlertTriangle className="h-6 w-6 text-danger" />
        <p className="text-sm">{errorMessage || "Could not load HTML study material."}</p>
      </div>
    );
  }

  return (
    <iframe
      srcDoc={htmlSrcDoc}
      title={fileName}
      className="h-full w-full border-0 bg-[#05070d]"
      sandbox="allow-scripts allow-same-origin"
    />
  );
}