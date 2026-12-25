import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import "pdfjs-dist/web/pdf_viewer.css";
import { AlertTriangle, Check, Copy, Loader2, Trash2 } from "lucide-react";
import {
  getFileHighlights,
  saveFileHighlights,
  type HighlightColor,
  type NormalizedRect,
  type PdfHighlight,
} from "../../lib/recentHistory";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const PDFJS_CDN_BASE = `https://cdn.jsdelivr.net/npm/pdfjs-dist@${pdfjsLib.version}`;
const MAX_CANVAS_AREA = 16_000_000; // ~16 MP safe limit across desktop & mobile browsers
const INITIAL_PROBE_BYTES = 65_536; // 64 KB initial 206 probe for header + Content-Range size
const RANGE_CHUNK_SIZE = 524_288; // 512 KB chunk size hint for PDF.js
const MAX_CONCURRENT_RANGE_FETCHES = 6; // Cap parallel 206 requests over HTTP/2 & HTTP/3
const WINDOW_RADIUS = 10; // Render 10 pages backward and 10 pages forward
const EVICT_AFTER_MS = 2 * 60 * 1000; // 2 minutes outside the ±10 window
const EVICT_CHECK_INTERVAL_MS = 15 * 1000; // Check every 15 seconds

export interface PdfControlState {
  ready: boolean;
  currentPage: number;
  numPages: number;
  scale: number;
  rotation: number;
  prevPage: () => void;
  nextPage: () => void;
  rotate: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
}

interface PdfCanvasViewerProps {
  url: string;
  fileName: string;
  fileId?: string;
  onControlsChange?: (controls: PdfControlState | null) => void;
}

interface PendingFocalAnchor {
  contentX: number;
  contentY: number;
  viewportX: number;
  viewportY: number;
  prevScale: number;
}

interface PageRenderMeta {
  scale: number;
  rotation: number;
  lastInWindowAt: number;
}

interface SelectionPopoverState {
  page: number;
  text: string;
  rects: NormalizedRect[];
  x: number;
  y: number;
}

interface ActiveHighlightPopover {
  id: string;
  x: number;
  y: number;
}

interface EmptySpaceDragState {
  active: boolean;
  textLayerEl: HTMLDivElement;
  hasAnchor: boolean;
}

interface CaretPosition {
  offsetNode: Node;
  offset: number;
}

type DocumentWithCaretPosition = Document & {
  caretPositionFromPoint?: (x: number, y: number) => CaretPosition | null;
};

type PageSizeMap = Map<number, { width: number; height: number }>;
type PageRotateMap = Map<number, number>;
type PageMetaMap = Map<number, PageRenderMeta>;
type RenderTaskMap = Map<number, pdfjsLib.RenderTask>;
type TextLayerMap = Map<number, pdfjsLib.TextLayer>;

const HIGHLIGHT_SWATCHES: {
  color: HighlightColor;
  label: string;
  dotClass: string;
  overlayClass: string;
}[] = [
  {
    color: "yellow",
    label: "Yellow",
    dotClass: "bg-yellow-300 ring-yellow-400",
    overlayClass: "bg-yellow-300/55 hover:bg-yellow-300/75",
  },
  {
    color: "green",
    label: "Green",
    dotClass: "bg-emerald-300 ring-emerald-400",
    overlayClass: "bg-emerald-300/50 hover:bg-emerald-300/70",
  },
  {
    color: "pink",
    label: "Pink",
    dotClass: "bg-rose-300 ring-rose-400",
    overlayClass: "bg-rose-300/50 hover:bg-rose-300/70",
  },
];

function getOverlayClass(color: HighlightColor): string {
  return (
    HIGHLIGHT_SWATCHES.find((s) => s.color === color)?.overlayClass ??
    "bg-yellow-300/55 hover:bg-yellow-300/75"
  );
}

/** Resolve exact DOM text node + offset at viewport coordinates */
function getCaretPoint(
  clientX: number,
  clientY: number
): { node: Node; offset: number } | null {
  const docWithCaret = document as DocumentWithCaretPosition;
  if (typeof docWithCaret.caretPositionFromPoint === "function") {
    const pos = docWithCaret.caretPositionFromPoint(clientX, clientY);
    if (pos) return { node: pos.offsetNode, offset: pos.offset };
  }
  if (typeof document.caretRangeFromPoint === "function") {
    const range = document.caretRangeFromPoint(clientX, clientY);
    if (range) return { node: range.startContainer, offset: range.startOffset };
  }
  return null;
}

/** Merge adjacent client rects on the same line into clean highlight strips */
function mergeLineRects(rects: NormalizedRect[]): NormalizedRect[] {
  if (rects.length <= 1) return rects;
  const sorted = [...rects].sort((a, b) =>
    Math.abs(a.y - b.y) < 0.005 ? a.x - b.x : a.y - b.y
  );

  const merged: NormalizedRect[] = [sorted[0]];
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = sorted[i];
    const sameLine =
      Math.abs(prev.y - curr.y) < Math.max(prev.h, curr.h) * 0.45 &&
      Math.abs(prev.h - curr.h) < Math.max(prev.h, curr.h) * 0.5;
    const overlapsOrTouches = curr.x <= prev.x + prev.w + 0.006;

    if (sameLine && overlapsOrTouches) {
      const right = Math.max(prev.x + prev.w, curr.x + curr.w);
      const top = Math.min(prev.y, curr.y);
      const bottom = Math.max(prev.y + prev.h, curr.y + curr.h);
      prev.x = Math.min(prev.x, curr.x);
      prev.y = top;
      prev.w = right - prev.x;
      prev.h = bottom - top;
    } else {
      merged.push(curr);
    }
  }
  return merged;
}

/** Extract total byte size from HTTP 206 Content-Range header (e.g. "bytes 0-65535/148291584") */
function parseTotalBytesFromContentRange(contentRange: string | null): number {
  if (!contentRange) return 0;
  const match = /\/(\d+)\s*$/i.exec(contentRange.trim());
  return match ? Number(match[1]) : 0;
}

export default function PdfCanvasViewer({
  url,
  fileName,
  fileId,
  onControlsChange,
}: PdfCanvasViewerProps) {
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [scale, setScale] = useState<number | null>(null);
  const [rotation, setRotation] = useState(0);
  const [containerWidth, setContainerWidth] = useState(0);
  const [userZoomed, setUserZoomed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadProgress, setLoadProgress] = useState("");
  const [error, setError] = useState("");

  // Highlights state synced with icse_continue_history_v1 (last 4 files only)
  const [highlights, setHighlights] = useState<PdfHighlight[]>([]);
  const [selectionPopover, setSelectionPopover] =
    useState<SelectionPopoverState | null>(null);
  const [activeHighlightPopover, setActiveHighlightPopover] =
    useState<ActiveHighlightPopover | null>(null);
  const [copiedFeedback, setCopiedFeedback] = useState(false);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const pageWrapperRefs = useRef<(HTMLDivElement | null)[]>([]);
  const canvasRefs = useRef<(HTMLCanvasElement | null)[]>([]);
  const textLayerRefs = useRef<(HTMLDivElement | null)[]>([]);

  // Per-page unscaled sizes & intrinsic PDF page rotations
  const pageSizesRef = useRef<PageSizeMap>(new Map());
  const pageIntrinsicRotateRef = useRef<PageRotateMap>(new Map());
  const defaultPageSizeRef = useRef<{ width: number; height: number }>({
    width: 595,
    height: 842,
  });

  // Tracks which pages currently have live pixels in RAM/GPU and when they were last in the ±10 window
  const renderedMetaRef = useRef<PageMetaMap>(new Map());
  const inFlightPagesRef = useRef<Set<number>>(new Set());
  const activeRenderTasksRef = useRef<RenderTaskMap>(new Map());
  const activeTextLayersRef = useRef<TextLayerMap>(new Map());

  const scaleRef = useRef<number>(1);
  const currentPageRef = useRef<number>(1);
  const rotationRef = useRef<number>(0);
  const pendingAnchorRef = useRef<PendingFocalAnchor | null>(null);
  const emptySpaceDragRef = useRef<EmptySpaceDragState | null>(null);

  // Resolve canonical file ID (matches item.driveId / item.id in icse_continue_history_v1)
  const resolvedFileId = useMemo(() => {
    if (fileId) return fileId;
    try {
      const parsed = new URL(url, window.location.origin);
      const idParam = parsed.searchParams.get("id");
      if (idParam) return idParam;
    } catch {
      // Fallback to fileName
    }
    return fileName;
  }, [fileId, url, fileName]);

  useEffect(() => {
    if (scale !== null) scaleRef.current = scale;
  }, [scale]);

  useEffect(() => {
    currentPageRef.current = currentPage;
  }, [currentPage]);

  useEffect(() => {
    rotationRef.current = rotation;
  }, [rotation]);

  const getPageBaseSize = (pageNum: number) =>
    pageSizesRef.current.get(pageNum) ?? defaultPageSizeRef.current;

  // Load saved highlights for this file (if it is among the last 4 files in browser cache)
  useEffect(() => {
    setHighlights(getFileHighlights(resolvedFileId));
    setSelectionPopover(null);
    setActiveHighlightPopover(null);
  }, [resolvedFileId]);

  const updateAndPersistHighlights = (
    updater: (prev: PdfHighlight[]) => PdfHighlight[]
  ) => {
    setHighlights((prev) => {
      const next = updater(prev);
      saveFileHighlights(resolvedFileId, fileName, next);
      return next;
    });
  };

  // 1. Strict HTTP 206 Partial Content loader with exact byte-range delivery
  useEffect(() => {
    let cancelled = false;
    const abortController = new AbortController();
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    setLoading(true);
    setLoadProgress("");
    setError("");
    setPdfDoc(null);
    setScale(null);
    setCurrentPage(1);
    setRotation(0);
    setUserZoomed(false);

    pageSizesRef.current.clear();
    pageIntrinsicRotateRef.current.clear();
    renderedMetaRef.current.clear();
    inFlightPagesRef.current.clear();
    activeRenderTasksRef.current.forEach((task) => task.cancel());
    activeRenderTasksRef.current.clear();
    activeTextLayersRef.current.forEach((tl) => tl.cancel());
    activeTextLayersRef.current.clear();
    pendingAnchorRef.current = null;
    emptySpaceDragRef.current = null;

    (async () => {
      try {
        const probeEnd = INITIAL_PROBE_BYTES - 1;
        const probeRes = await fetch(url, {
          method: "GET",
          headers: { Range: `bytes=0-${probeEnd}` },
          signal: abortController.signal,
        });

        if (cancelled) return;

        if (!probeRes.ok && probeRes.status !== 206) {
          throw new Error(`Failed to load PDF (HTTP ${probeRes.status}).`);
        }

        const totalBytes = parseTotalBytesFromContentRange(
          probeRes.headers.get("Content-Range")
        );

        // Fallback only if upstream explicitly refused 206 and returned the full 200 stream
        if (probeRes.status !== 206 || totalBytes <= 0) {
          const fullBuf = await probeRes.arrayBuffer();
          if (cancelled) return;

          loadingTask = pdfjsLib.getDocument({
            data: new Uint8Array(fullBuf),
            wasmUrl: `${PDFJS_CDN_BASE}/wasm/`,
            cMapUrl: `${PDFJS_CDN_BASE}/cmaps/`,
            cMapPacked: true,
            standardFontDataUrl: `${PDFJS_CDN_BASE}/standard_fonts/`,
            maxImageSize: -1,
          });
        } else {
          const initialBuf = await probeRes.arrayBuffer();
          if (cancelled) return;

          let loadedBytes = initialBuf.byteLength;
          const totalMb = (totalBytes / (1024 * 1024)).toFixed(1);
          setLoadProgress(
            `${(loadedBytes / (1024 * 1024)).toFixed(1)} MB / ${totalMb} MB`
          );

          // `progressiveDone = false` stops PDF.js from calling requestAllChunks() on linearized PDFs
          const rangeTransport = new pdfjsLib.PDFDataRangeTransport(
            totalBytes,
            new Uint8Array(initialBuf),
            false
          );

          type RangeJob = { begin: number; end: number };
          const queue: RangeJob[] = [];
          const inFlightKeys = new Set<string>();
          let activeFetches = 0;

          const pumpQueue = () => {
            while (
              !cancelled &&
              activeFetches < MAX_CONCURRENT_RANGE_FETCHES &&
              queue.length > 0
            ) {
              const job = queue.shift()!;
              const key = `${job.begin}-${job.end}`;
              activeFetches++;

              const safeEnd = Math.min(job.end, totalBytes);
              fetch(url, {
                method: "GET",
                headers: { Range: `bytes=${job.begin}-${safeEnd - 1}` },
                signal: abortController.signal,
              })
                .then(async (res) => {
                  if (cancelled) {
                    res.body?.cancel().catch(() => {});
                    return;
                  }
                  if (res.status !== 206) {
                    res.body?.cancel().catch(() => {});
                    throw new Error(
                      `Expected HTTP 206 Partial Content, got ${res.status}`
                    );
                  }
                  const buf = await res.arrayBuffer();
                  if (cancelled) return;

                  loadedBytes = Math.min(
                    totalBytes,
                    loadedBytes + buf.byteLength
                  );
                  setLoadProgress(
                    `${(loadedBytes / (1024 * 1024)).toFixed(1)} MB / ${totalMb} MB`
                  );

                  // Deliver exact [begin, end) bytes untouched to PDF.js
                  rangeTransport.onDataRange(job.begin, new Uint8Array(buf));
                })
                .catch((err: unknown) => {
                  if (
                    cancelled ||
                    (err as { name?: string })?.name === "AbortError"
                  ) {
                    return;
                  }
                  setError(
                    (err as { message?: string })?.message ||
                      "Failed to stream PDF byte range."
                  );
                  setLoading(false);
                })
                .finally(() => {
                  activeFetches--;
                  inFlightKeys.delete(key);
                  pumpQueue();
                });
            }
          };

          rangeTransport.requestDataRange = (begin: number, end: number) => {
            if (cancelled || begin >= end || begin >= totalBytes) return;
            const key = `${begin}-${end}`;
            if (inFlightKeys.has(key)) return;
            inFlightKeys.add(key);
            queue.push({ begin, end });
            pumpQueue();
          };

          loadingTask = pdfjsLib.getDocument({
            range: rangeTransport,
            disableStream: true,
            disableRange: false,
            disableAutoFetch: true,
            rangeChunkSize: RANGE_CHUNK_SIZE,
            wasmUrl: `${PDFJS_CDN_BASE}/wasm/`,
            cMapUrl: `${PDFJS_CDN_BASE}/cmaps/`,
            cMapPacked: true,
            standardFontDataUrl: `${PDFJS_CDN_BASE}/standard_fonts/`,
            maxImageSize: -1,
          });
        }

        const doc = await loadingTask.promise;
        if (cancelled) {
          void loadingTask.destroy();
          return;
        }

        const firstPage = await doc.getPage(1);
        if (cancelled) {
          firstPage.cleanup();
          void loadingTask.destroy();
          return;
        }

        const normalizedRotate = ((firstPage.rotate % 360) + 360) % 360;
        const vp = firstPage.getViewport({
          scale: 1,
          rotation: normalizedRotate,
        });
        const firstSize = { width: vp.width, height: vp.height };
        defaultPageSizeRef.current = firstSize;
        pageSizesRef.current.set(1, firstSize);
        pageIntrinsicRotateRef.current.set(1, normalizedRotate);
        firstPage.cleanup();

        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setLoading(false);
      } catch (err: unknown) {
        if (cancelled || (err as { name?: string })?.name === "AbortError") {
          return;
        }
        setError(
          (err as { message?: string })?.message ||
            "Failed to load PDF document."
        );
        setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      abortController.abort();
      activeRenderTasksRef.current.forEach((task) => task.cancel());
      activeRenderTasksRef.current.clear();
      activeTextLayersRef.current.forEach((tl) => tl.cancel());
      activeTextLayersRef.current.clear();
      if (loadingTask) {
        void loadingTask.destroy();
      }
    };
  }, [url]);

  // 2. Measure scroll container width responsively
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = () => {
      setContainerWidth(el.clientWidth);
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(el);
    return () => observer.disconnect();
  }, [pdfDoc]);

  // 3. Auto-fit scale to container width unless user zoomed manually
  useEffect(() => {
    if (!pdfDoc || containerWidth <= 0 || userZoomed) return;
    const base = getPageBaseSize(1);
    const isSwapped = rotation % 180 !== 0;
    const targetWidth = isSwapped ? base.height : base.width;
    const horizontalPadding = containerWidth < 640 ? 16 : 32;
    const availableWidth = Math.max(240, containerWidth - horizontalPadding);
    const fitScale = Math.min(2.0, Math.max(0.35, availableWidth / targetWidth));
    setScale(Number(fitScale.toFixed(3)));
  }, [pdfDoc, containerWidth, rotation, userZoomed]);

  // 4. Synchronously sync text layer dimensions & scale CSS vars, and restore scroll anchor on zoom
  useLayoutEffect(() => {
    if (!pdfDoc || scale === null) return;

    const isSwapped = rotation % 180 !== 0;
    for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
      const textLayerDiv = textLayerRefs.current[pageNum - 1];
      if (!textLayerDiv) continue;

      const base = getPageBaseSize(pageNum);
      const w = Math.floor((isSwapped ? base.height : base.width) * scale);
      const h = Math.floor((isSwapped ? base.width : base.height) * scale);

      textLayerDiv.style.width = `${w}px`;
      textLayerDiv.style.height = `${h}px`;
      textLayerDiv.style.setProperty("--scale-factor", String(scale));
      textLayerDiv.style.setProperty("--total-scale-factor", String(scale));
    }

    const anchor = pendingAnchorRef.current;
    const container = containerRef.current;
    const content = contentRef.current;
    if (!anchor || !container || !content) return;

    const ratio = scale / anchor.prevScale;
    const nextScrollLeft =
      content.offsetLeft + anchor.contentX * ratio - anchor.viewportX;
    const nextScrollTop =
      content.offsetTop + anchor.contentY * ratio - anchor.viewportY;

    container.scrollTo({
      left: Math.max(0, nextScrollLeft),
      top: Math.max(0, nextScrollTop),
      behavior: "auto",
    });

    pendingAnchorRef.current = null;
  }, [pdfDoc, scale, rotation]);

  // 5A. Cancel in-flight renders when scale/rotation changes so active window re-renders cleanly
  useEffect(() => {
    activeRenderTasksRef.current.forEach((task) => task.cancel());
    activeRenderTasksRef.current.clear();
    activeTextLayersRef.current.forEach((tl) => tl.cancel());
    activeTextLayersRef.current.clear();
    inFlightPagesRef.current.clear();
  }, [pdfDoc, scale, rotation]);

  // 5B. Windowed Rendering: strictly render ONLY [currentPage - 10 .. currentPage + 10]
  useEffect(() => {
    if (!pdfDoc || scale === null) return;
    let cancelled = false;

    const minPage = Math.max(1, currentPage - WINDOW_RADIUS);
    const maxPage = Math.min(pdfDoc.numPages, currentPage + WINDOW_RADIUS);
    const now = Date.now();

    const pagesToRender: number[] = [];
    for (let p = minPage; p <= maxPage; p++) {
      pagesToRender.push(p);
    }
    pagesToRender.sort(
      (a, b) => Math.abs(a - currentPage) - Math.abs(b - currentPage)
    );

    const renderPage = async (pageNum: number) => {
      if (cancelled) return;

      const existingMeta = renderedMetaRef.current.get(pageNum);
      if (
        existingMeta &&
        existingMeta.scale === scale &&
        existingMeta.rotation === rotation
      ) {
        existingMeta.lastInWindowAt = Date.now();
        return;
      }

      if (inFlightPagesRef.current.has(pageNum)) return;
      inFlightPagesRef.current.add(pageNum);

      try {
        const page = await pdfDoc.getPage(pageNum);
        if (cancelled) {
          page.cleanup();
          return;
        }

        const intrinsicRotate = ((page.rotate % 360) + 360) % 360;
        const effectiveRotate = (((intrinsicRotate + rotation) % 360) + 360) % 360;

        if (!pageSizesRef.current.has(pageNum)) {
          const baseVp = page.getViewport({
            scale: 1,
            rotation: intrinsicRotate,
          });
          pageSizesRef.current.set(pageNum, {
            width: baseVp.width,
            height: baseVp.height,
          });
          pageIntrinsicRotateRef.current.set(pageNum, intrinsicRotate);
        }

        const canvas = canvasRefs.current[pageNum - 1];
        const textLayerDiv = textLayerRefs.current[pageNum - 1];
        if (!canvas) {
          page.cleanup();
          return;
        }

        // 1x CSS viewport — MUST match wrapper size, canvas CSS size & TextLayer
        const cssViewport = page.getViewport({
          scale,
          rotation: effectiveRotate,
        });

        const rawDpr = window.devicePixelRatio || 1;
        const totalCssPixels = cssViewport.width * cssViewport.height;
        const maxSafeDpr = Math.sqrt(
          MAX_CANVAS_AREA / Math.max(1, totalCssPixels)
        );
        const outputScale = Math.max(1, Math.min(rawDpr, maxSafeDpr, 2.5));

        const targetW = Math.floor(cssViewport.width * outputScale);
        const targetH = Math.floor(cssViewport.height * outputScale);
        const cssW = Math.floor(cssViewport.width);
        const cssH = Math.floor(cssViewport.height);

        const offscreen = document.createElement("canvas");
        offscreen.width = targetW;
        offscreen.height = targetH;
        const offCtx = offscreen.getContext("2d", { alpha: false });
        if (!offCtx) {
          page.cleanup();
          return;
        }

        offCtx.fillStyle = "#ffffff";
        offCtx.fillRect(0, 0, targetW, targetH);

        const transform =
          outputScale !== 1
            ? [outputScale, 0, 0, outputScale, 0, 0]
            : undefined;

        const renderTask = page.render({
          canvasContext: offCtx,
          canvas: offscreen,
          viewport: cssViewport,
          transform,
        });
        activeRenderTasksRef.current.set(pageNum, renderTask);

        await renderTask.promise;
        activeRenderTasksRef.current.delete(pageNum);

        if (cancelled) {
          offscreen.width = 0;
          offscreen.height = 0;
          page.cleanup();
          return;
        }

        canvas.width = targetW;
        canvas.height = targetH;
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;

        const visibleCtx = canvas.getContext("2d", { alpha: false });
        if (visibleCtx) {
          visibleCtx.drawImage(offscreen, 0, 0);
        }

        offscreen.width = 0;
        offscreen.height = 0;

        if (textLayerDiv && !cancelled) {
          activeTextLayersRef.current.get(pageNum)?.cancel();
          textLayerDiv.innerHTML = "";
          textLayerDiv.style.width = `${cssW}px`;
          textLayerDiv.style.height = `${cssH}px`;
          textLayerDiv.style.setProperty("--scale-factor", String(scale));
          textLayerDiv.style.setProperty("--total-scale-factor", String(scale));

          const textContent = await page.getTextContent();
          if (!cancelled) {
            const textLayer = new pdfjsLib.TextLayer({
              textContentSource: textContent,
              container: textLayerDiv,
              viewport: cssViewport,
            });
            activeTextLayersRef.current.set(pageNum, textLayer);
            await textLayer.render();
            activeTextLayersRef.current.delete(pageNum);
          }
        }

        renderedMetaRef.current.set(pageNum, {
          scale,
          rotation,
          lastInWindowAt: now,
        });

        page.cleanup();
      } catch (err: unknown) {
        if (
          (err as { name?: string })?.name !== "RenderingCancelledException"
        ) {
          // Ignore transient cancellation during rapid scrolling
        }
      } finally {
        inFlightPagesRef.current.delete(pageNum);
      }
    };

    void (async () => {
      for (const pageNum of pagesToRender) {
        if (cancelled) break;
        await renderPage(pageNum);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [pdfDoc, currentPage, scale, rotation]);

  // 5C. 2-Minute RAM & GPU Eviction Sweep for pages outside [currentPage - 10 .. currentPage + 10]
  useEffect(() => {
    if (!pdfDoc) return;

    const evictStalePages = async () => {
      const now = Date.now();
      const activePage = currentPageRef.current;
      const minKeep = Math.max(1, activePage - WINDOW_RADIUS);
      const maxKeep = Math.min(pdfDoc.numPages, activePage + WINDOW_RADIUS);

      for (const [pageNum, meta] of renderedMetaRef.current.entries()) {
        if (pageNum >= minKeep && pageNum <= maxKeep) {
          meta.lastInWindowAt = now;
          continue;
        }

        if (now - meta.lastInWindowAt >= EVICT_AFTER_MS) {
          const canvas = canvasRefs.current[pageNum - 1];
          if (canvas) {
            const ctx = canvas.getContext("2d");
            ctx?.clearRect(0, 0, canvas.width, canvas.height);
            canvas.width = 0;
            canvas.height = 0;
          }

          const textLayerDiv = textLayerRefs.current[pageNum - 1];
          if (textLayerDiv) {
            textLayerDiv.innerHTML = "";
          }

          try {
            const page = await pdfDoc.getPage(pageNum);
            page.cleanup();
          } catch {
            // Ignore if document is already destroyed
          }

          renderedMetaRef.current.delete(pageNum);
        }
      }
    };

    const intervalId = window.setInterval(
      evictStalePages,
      EVICT_CHECK_INTERVAL_MS
    );
    return () => window.clearInterval(intervalId);
  }, [pdfDoc]);

  // 6. Track text selections & guard against violent empty-space drag snapping
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement | null;

      if (target?.closest("[data-highlight-ui]")) {
        return;
      }

      setActiveHighlightPopover(null);
      setCopiedFeedback(false);

      const textLayerEl = target?.closest(
        ".textLayer"
      ) as HTMLDivElement | null;
      if (!textLayerEl) {
        emptySpaceDragRef.current = null;
        return;
      }

      const isTextSpan =
        target?.tagName === "SPAN" &&
        Boolean(target.textContent && target.textContent.trim().length > 0);

      if (isTextSpan) {
        emptySpaceDragRef.current = null;
        return;
      }

      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      setSelectionPopover(null);

      emptySpaceDragRef.current = {
        active: true,
        textLayerEl,
        hasAnchor: false,
      };
    };

    const handlePointerMove = (e: PointerEvent) => {
      const drag = emptySpaceDragRef.current;
      if (!drag?.active) return;

      const target = document.elementFromPoint(
        e.clientX,
        e.clientY
      ) as HTMLElement | null;
      const overTextSpan =
        target?.tagName === "SPAN" &&
        Boolean(target.closest(".textLayer")) &&
        Boolean(target.textContent && target.textContent.trim().length > 0);

      if (!overTextSpan) return;

      const caret = getCaretPoint(e.clientX, e.clientY);
      const sel = window.getSelection();
      if (!caret || !sel) return;

      if (!drag.hasAnchor) {
        sel.removeAllRanges();
        const range = document.createRange();
        range.setStart(caret.node, caret.offset);
        range.setEnd(caret.node, caret.offset);
        sel.addRange(range);
        drag.hasAnchor = true;
      } else if (typeof sel.extend === "function") {
        try {
          sel.extend(caret.node, caret.offset);
        } catch {
          // Ignore cross-node boundary errors
        }
      }
    };

    const resolveTextSelection = () => {
      const wasEmptyDrag = emptySpaceDragRef.current?.active;
      emptySpaceDragRef.current = null;

      if (wasEmptyDrag && !window.getSelection()?.toString().trim()) {
        return;
      }

      const sel = window.getSelection();
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionPopover(null);
        return;
      }

      const selectedText = sel.toString().trim();
      if (!selectedText) {
        setSelectionPopover(null);
        return;
      }

      const range = sel.getRangeAt(0);
      const commonNode =
        range.commonAncestorContainer.nodeType === Node.ELEMENT_NODE
          ? (range.commonAncestorContainer as HTMLElement)
          : range.commonAncestorContainer.parentElement;

      const wrapper = commonNode?.closest(
        "[data-page-number]"
      ) as HTMLElement | null;
      if (!wrapper) {
        setSelectionPopover(null);
        return;
      }

      const pageNum = Number(wrapper.dataset.pageNumber || 0);
      if (!pageNum) return;

      const wrapperRect = wrapper.getBoundingClientRect();
      if (wrapperRect.width <= 0 || wrapperRect.height <= 0) return;

      const rawRects = Array.from(range.getClientRects()).filter(
        (r) => r.width > 1 && r.height > 1
      );
      if (rawRects.length === 0) {
        setSelectionPopover(null);
        return;
      }

      const normalized: NormalizedRect[] = rawRects.map((r) => ({
        x: Math.max(0, Math.min(1, (r.left - wrapperRect.left) / wrapperRect.width)),
        y: Math.max(0, Math.min(1, (r.top - wrapperRect.top) / wrapperRect.height)),
        w: Math.max(0, Math.min(1, r.width / wrapperRect.width)),
        h: Math.max(0, Math.min(1, r.height / wrapperRect.height)),
      }));

      const merged = mergeLineRects(normalized);
      const firstRect = rawRects[0];
      const containerRect = container.getBoundingClientRect();

      const popoverX = Math.max(
        containerRect.left + 90,
        Math.min(
          containerRect.right - 90,
          firstRect.left + firstRect.width / 2
        )
      );
      const popoverY = Math.max(containerRect.top + 48, firstRect.top - 10);

      setSelectionPopover({
        page: pageNum,
        text: selectedText,
        rects: merged,
        x: popoverX,
        y: popoverY,
      });
    };

    const handlePointerUp = () => {
      window.setTimeout(resolveTextSelection, 10);
    };

    container.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);

    return () => {
      container.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
    };
  }, [pdfDoc]);

  // 7. Focal-point zoom (Ctrl/Cmd+Wheel & 2-finger touch pinch)
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !pdfDoc) return;

    const applyZoomAtClientPoint = (
      nextScaleRaw: number,
      clientX: number,
      clientY: number
    ) => {
      const content = contentRef.current;
      const prevScale = scaleRef.current;
      if (!content || prevScale <= 0) return;

      const clamped = Number(
        Math.min(3.5, Math.max(0.35, nextScaleRaw)).toFixed(3)
      );
      if (Math.abs(clamped - prevScale) < 0.001) return;

      const containerRect = container.getBoundingClientRect();
      const viewportX = clientX - containerRect.left;
      const viewportY = clientY - containerRect.top;

      const contentX = container.scrollLeft + viewportX - content.offsetLeft;
      const contentY = container.scrollTop + viewportY - content.offsetTop;

      pendingAnchorRef.current = {
        contentX,
        contentY,
        viewportX,
        viewportY,
        prevScale,
      };

      setUserZoomed(true);
      setScale(clamped);
    };

    const handleWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      e.stopPropagation();

      const factor = Math.exp(-e.deltaY * 0.0025);
      applyZoomAtClientPoint(scaleRef.current * factor, e.clientX, e.clientY);
    };

    let pinchStartDist = 0;
    let pinchStartScale = 1;

    const getTouchDistance = (t1: Touch, t2: Touch) =>
      Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    const handleTouchStart = (e: TouchEvent) => {
      if (e.touches.length === 2) {
        pinchStartDist = getTouchDistance(e.touches[0], e.touches[1]);
        pinchStartScale = scaleRef.current;
      }
    };

    const handleTouchMove = (e: TouchEvent) => {
      if (e.touches.length !== 2 || pinchStartDist <= 0) return;
      e.preventDefault();
      const dist = getTouchDistance(e.touches[0], e.touches[1]);
      const midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
      const midY = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      applyZoomAtClientPoint(
        pinchStartScale * (dist / pinchStartDist),
        midX,
        midY
      );
    };

    const handleTouchEnd = (e: TouchEvent) => {
      if (e.touches.length < 2) {
        pinchStartDist = 0;
      }
    };

    container.addEventListener("wheel", handleWheel, { passive: false });
    container.addEventListener("touchstart", handleTouchStart, {
      passive: true,
    });
    container.addEventListener("touchmove", handleTouchMove, {
      passive: false,
    });
    container.addEventListener("touchend", handleTouchEnd, { passive: true });
    container.addEventListener("touchcancel", handleTouchEnd, {
      passive: true,
    });

    return () => {
      container.removeEventListener("wheel", handleWheel);
      container.removeEventListener("touchstart", handleTouchStart);
      container.removeEventListener("touchmove", handleTouchMove);
      container.removeEventListener("touchend", handleTouchEnd);
      container.removeEventListener("touchcancel", handleTouchEnd);
    };
  }, [pdfDoc]);

  // 8. Track active page on scroll
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !pdfDoc || numPages <= 0) return;

    let rafId = 0;
    const updateActivePage = () => {
      setSelectionPopover(null);
      setActiveHighlightPopover(null);

      const containerRect = container.getBoundingClientRect();
      const midY = containerRect.top + containerRect.height * 0.45;

      let closestPage = 1;
      let smallestDistance = Infinity;

      for (let i = 0; i < numPages; i++) {
        const el = pageWrapperRefs.current[i];
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.top <= midY && rect.bottom >= midY) {
          closestPage = i + 1;
          break;
        }
        const center = (rect.top + rect.bottom) / 2;
        const dist = Math.abs(center - midY);
        if (dist < smallestDistance) {
          smallestDistance = dist;
          closestPage = i + 1;
        }
      }

      setCurrentPage(closestPage);
    };

    const onScroll = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(updateActivePage);
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(rafId);
      container.removeEventListener("scroll", onScroll);
    };
  }, [pdfDoc, numPages]);

  const scrollToPage = (targetPage: number) => {
    const clamped = Math.max(1, Math.min(numPages, targetPage));
    setCurrentPage(clamped);
    const el = pageWrapperRefs.current[clamped - 1];
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  // 9. Expose controls to ViewerModal header
  useEffect(() => {
    if (!onControlsChange) return;

    if (!pdfDoc || scale === null || numPages <= 0) {
      onControlsChange(null);
      return;
    }

    const zoomFromCenter = (nextScaleRaw: number) => {
      const container = containerRef.current;
      const content = contentRef.current;
      const prevScale = scaleRef.current;
      const clamped = Number(
        Math.min(3.5, Math.max(0.35, nextScaleRaw)).toFixed(3)
      );

      if (container && content && prevScale > 0) {
        const viewportX = container.clientWidth / 2;
        const viewportY = container.clientHeight / 2;
        pendingAnchorRef.current = {
          contentX: container.scrollLeft + viewportX - content.offsetLeft,
          contentY: container.scrollTop + viewportY - content.offsetTop,
          viewportX,
          viewportY,
          prevScale,
        };
      }

      setUserZoomed(true);
      setScale(clamped);
    };

    onControlsChange({
      ready: true,
      currentPage,
      numPages,
      scale,
      rotation,
      prevPage: () => scrollToPage(currentPageRef.current - 1),
      nextPage: () => scrollToPage(currentPageRef.current + 1),
      rotate: () => setRotation((prev) => (prev + 90) % 360),
      zoomIn: () => zoomFromCenter(scaleRef.current + 0.2),
      zoomOut: () => zoomFromCenter(scaleRef.current - 0.2),
    });
  }, [pdfDoc, currentPage, numPages, scale, rotation, onControlsChange]);

  useEffect(() => {
    return () => {
      onControlsChange?.(null);
    };
  }, [onControlsChange]);

  const handleApplyHighlight = (color: HighlightColor) => {
    if (!selectionPopover) return;
    const newHighlight: PdfHighlight = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      page: selectionPopover.page,
      text: selectionPopover.text,
      rects: selectionPopover.rects,
      color,
      createdAt: Date.now(),
    };

    updateAndPersistHighlights((prev) => [...prev, newHighlight]);
    window.getSelection()?.removeAllRanges();
    setSelectionPopover(null);
  };

  const handleCopySelection = async () => {
    if (!selectionPopover) return;
    try {
      await navigator.clipboard.writeText(selectionPopover.text);
      setCopiedFeedback(true);
      window.setTimeout(() => {
        setCopiedFeedback(false);
        window.getSelection()?.removeAllRanges();
        setSelectionPopover(null);
      }, 650);
    } catch {
      setSelectionPopover(null);
    }
  };

  const handleDeleteHighlight = (id: string) => {
    updateAndPersistHighlights((prev) => prev.filter((h) => h.id !== id));
    setActiveHighlightPopover(null);
  };

  const handleRecolorHighlight = (id: string, color: HighlightColor) => {
    updateAndPersistHighlights((prev) =>
      prev.map((h) => (h.id === id ? { ...h, color } : h))
    );
    setActiveHighlightPopover(null);
  };

  if (loading) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-4 text-center">
        <Loader2 className="h-7 w-7 animate-spin text-sky-400" />
        <p className="text-sm font-medium text-slate-200">
          Rendering {fileName}...
        </p>
        {loadProgress && (
          <p className="font-mono text-xs text-slate-400">{loadProgress}</p>
        )}
      </div>
    );
  }

  if (error || !pdfDoc) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center gap-3 px-4 text-center">
        <div className="flex h-11 w-11 items-center justify-center rounded-full bg-rose-500/15 text-rose-400">
          <AlertTriangle className="h-5 w-5" />
        </div>
        <p className="text-sm font-medium text-slate-200">
          Unable to render PDF
        </p>
        <p className="max-w-md text-xs text-slate-400">
          {error || "The PDF stream could not be decoded."}
        </p>
      </div>
    );
  }

  const effectiveScale = scale ?? 1;

  return (
    <div
      ref={containerRef}
      className="relative h-full w-full overflow-auto bg-[#0b0f19] select-text"
    >
      <style>{`
        .textLayer {
          position: absolute;
          inset: 0;
          overflow: hidden;
          user-select: text;
          -webkit-user-select: text;
        }
        .textLayer ::selection {
          background: rgba(99, 102, 241, 0.32);
        }
      `}</style>

      <div
        ref={contentRef}
        className="mx-auto flex w-fit min-w-full flex-col items-center gap-3 px-2 py-3 sm:gap-4 sm:px-4 sm:py-4"
      >
        {Array.from({ length: numPages }, (_, idx) => {
          const pageNum = idx + 1;
          const base = getPageBaseSize(pageNum);
          const isSwapped = rotation % 180 !== 0;
          const placeholderW = Math.floor(
            (isSwapped ? base.height : base.width) * effectiveScale
          );
          const placeholderH = Math.floor(
            (isSwapped ? base.width : base.height) * effectiveScale
          );
          const pageHighlights = highlights.filter((h) => h.page === pageNum);

          return (
            <div
              key={pageNum}
              data-page-number={pageNum}
              ref={(el) => {
                pageWrapperRefs.current[idx] = el;
              }}
              style={{
                width: `${placeholderW}px`,
                height: `${placeholderH}px`,
              }}
              className="relative shrink-0 overflow-hidden bg-white shadow-[0_10px_30px_rgba(0,0,0,0.65)] ring-1 ring-white/10"
            >
              {/* Rendered PDF bitmap */}
              <canvas
                ref={(el) => {
                  canvasRefs.current[idx] = el;
                }}
                className="block"
              />

              {/* Persistent highlight overlays (stored for last 4 opened files) */}
              <div className="pointer-events-none absolute inset-0 z-10">
                {pageHighlights.map((hl) =>
                  hl.rects.map((r, rIdx) => (
                    <button
                      key={`${hl.id}-${rIdx}`}
                      type="button"
                      data-highlight-ui="true"
                      title="Click to edit or remove highlight"
                      onClick={(e) => {
                        e.stopPropagation();
                        const rect = e.currentTarget.getBoundingClientRect();
                        setSelectionPopover(null);
                        setActiveHighlightPopover({
                          id: hl.id,
                          x: rect.left + rect.width / 2,
                          y: rect.top - 8,
                        });
                      }}
                      style={{
                        left: `${r.x * 100}%`,
                        top: `${r.y * 100}%`,
                        width: `${r.w * 100}%`,
                        height: `${r.h * 100}%`,
                      }}
                      className={`pointer-events-auto absolute cursor-pointer rounded-[2px] mix-blend-multiply transition-colors ${getOverlayClass(
                        hl.color
                      )}`}
                    />
                  ))
                )}
              </div>

              {/* Selectable PDF.js text layer */}
              <div
                ref={(el) => {
                  textLayerRefs.current[idx] = el;
                }}
                className="textLayer z-20"
              />

              <span className="pointer-events-none absolute right-2 bottom-1.5 z-30 rounded bg-black/55 px-1.5 py-0.5 font-mono text-[10px] text-slate-200">
                {pageNum}
              </span>
            </div>
          );
        })}
      </div>

      {/* Floating Highlight / Copy Popover on text selection */}
      {selectionPopover && (
        <div
          data-highlight-ui="true"
          style={{
            left: `${selectionPopover.x}px`,
            top: `${selectionPopover.y}px`,
          }}
          className="fixed z-50 flex -translate-x-1/2 -translate-y-full items-center gap-1.5 rounded-lg border border-slate-700/90 bg-[#0d1322]/95 px-2 py-1.5 shadow-xl backdrop-blur-md"
        >
          {HIGHLIGHT_SWATCHES.map((swatch) => (
            <button
              key={swatch.color}
              type="button"
              onClick={() => handleApplyHighlight(swatch.color)}
              title={`Highlight ${swatch.label}`}
              className={`h-5 w-5 cursor-pointer rounded-full ring-1 transition-transform hover:scale-110 ${swatch.dotClass}`}
            />
          ))}
          <div className="mx-0.5 h-4 w-px bg-slate-700" />
          <button
            type="button"
            onClick={handleCopySelection}
            title="Copy selected text"
            className="flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-slate-200 hover:bg-slate-800"
          >
            {copiedFeedback ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                <span className="text-emerald-300">Copied</span>
              </>
            ) : (
              <>
                <Copy className="h-3.5 w-3.5 text-slate-300" />
                <span>Copy</span>
              </>
            )}
          </button>
        </div>
      )}

      {/* Floating Popover to recolor or delete an existing highlight */}
      {activeHighlightPopover && (
        <div
          data-highlight-ui="true"
          style={{
            left: `${activeHighlightPopover.x}px`,
            top: `${activeHighlightPopover.y}px`,
          }}
          className="fixed z-50 flex -translate-x-1/2 -translate-y-full items-center gap-1.5 rounded-lg border border-slate-700/90 bg-[#0d1322]/95 px-2 py-1.5 shadow-xl backdrop-blur-md"
        >
          {HIGHLIGHT_SWATCHES.map((swatch) => (
            <button
              key={swatch.color}
              type="button"
              onClick={() =>
                handleRecolorHighlight(activeHighlightPopover.id, swatch.color)
              }
              title={`Switch to ${swatch.label}`}
              className={`h-5 w-5 cursor-pointer rounded-full ring-1 transition-transform hover:scale-110 ${swatch.dotClass}`}
            />
          ))}
          <div className="mx-0.5 h-4 w-px bg-slate-700" />
          <button
            type="button"
            onClick={() => handleDeleteHighlight(activeHighlightPopover.id)}
            title="Remove highlight"
            className="flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Remove</span>
          </button>
        </div>
      )}
    </div>
  );
}