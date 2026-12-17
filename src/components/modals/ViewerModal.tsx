import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Loader2,
  RotateCw,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { applySeoMetadata } from "../../App";
import { fetchFileEmbed } from "../../lib/api";
import { isImageFile, isMarkdownFile, stripFileExtension } from "../../lib/fileTree";
import { getSavedBookChapterId, saveBookChapterId } from "../../lib/recentHistory";
import { triggerSecureDownload } from "../../lib/secureDownload";
import { useUI } from "../../context/UIContext";
import PdfCanvasViewer, { type PdfControlState } from "./PdfCanvasViewer";
import HtmlNotesViewer, { type HtmlViewerStatus } from "./HtmlNotesViewer";
import MarkdownNotesViewer, {
  type MarkdownViewerStatus,
} from "./MarkdownNotesViewer";

const PDF_STREAM_BASE = "/api/pdf";
const SITE_ORIGIN = "[https://icse-resource.pages.dev](https://icse-resource.pages.dev)";

type Status = "loading" | "ready" | "error";

function scrollChapterIntoList(
  container: HTMLDivElement | null,
  item: HTMLButtonElement | null,
  smooth: boolean
) {
  if (!container || !item) return;
  const itemTop = item.offsetTop;
  const itemBottom = itemTop + item.offsetHeight;
  const viewTop = container.scrollTop;
  const viewBottom = viewTop + container.clientHeight;

  if (itemTop < viewTop) {
    container.scrollTo({
      top: Math.max(0, itemTop - 8),
      behavior: smooth ? "smooth" : "auto",
    });
  } else if (itemBottom > viewBottom) {
    container.scrollTo({
      top: itemBottom - container.clientHeight + 8,
      behavior: smooth ? "smooth" : "auto",
    });
  }
}

export default function ViewerModal() {
  const { viewerFile, closeModal } = useUI();

  const [status, setStatus] = useState<Status>("loading");
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [pdfControls, setPdfControls] = useState<PdfControlState | null>(null);
  const [htmlStatus, setHtmlStatus] = useState<HtmlViewerStatus>("loading");
  const [markdownStatus, setMarkdownStatus] =
    useState<MarkdownViewerStatus>("loading");
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);

  const [activeChapterIndex, setActiveChapterIndex] = useState(0);
  const [isMobileChaptersOpen, setIsMobileChaptersOpen] = useState(false);

  const desktopListRef = useRef<HTMLDivElement | null>(null);
  const mobileListRef = useRef<HTMLDivElement | null>(null);
  const desktopChapterRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const mobileChapterRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const isBook = viewerFile?.type === "book";
  const viewerId = viewerFile?.id ?? "";
  const chapters = useMemo(
    () => (isBook ? viewerFile?.children ?? [] : []),
    [isBook, viewerFile]
  );

  // Restore last-opened chapter when opening a book
  useEffect(() => {
    if (!viewerFile || viewerFile.type !== "book") {
      setActiveChapterIndex(0);
      setIsMobileChaptersOpen(false);
      return;
    }

    const list = viewerFile.children ?? [];
    const savedId = getSavedBookChapterId(viewerFile.id);
    const savedIndex = savedId ? list.findIndex((ch) => ch.id === savedId) : -1;
    setActiveChapterIndex(savedIndex >= 0 ? savedIndex : 0);
    setIsMobileChaptersOpen(false);
  }, [viewerId, viewerFile]);

  const activeFile = useMemo(() => {
    if (!viewerFile) return null;
    if (!isBook) return viewerFile;
    return chapters[activeChapterIndex] ?? chapters[0] ?? null;
  }, [viewerFile, isBook, chapters, activeChapterIndex]);

  const activeFileId = activeFile?.id ?? "";
  const activeDriveId = activeFile?.driveId ?? "";
  const activeFileName = activeFile?.name ?? "";

  // Sync deep-link URL (?file=<driveId>) & SEO tags for search engine indexing
  useEffect(() => {
    if (!viewerFile || !activeFile) return;
    const shareableId = activeDriveId || activeFileId;
    if (!shareableId) return;

    const currentParams = new URLSearchParams(window.location.search);
    if (currentParams.get("file") !== shareableId) {
      currentParams.set("file", shareableId);
      const nextUrl = `${window.location.pathname}?${currentParams.toString()}`;
      window.history.pushState({ file: shareableId }, "", nextUrl);
    }

    const cleanFileTitle = stripFileExtension(activeFileName || viewerFile.name);
    const cleanBookTitle = stripFileExtension(viewerFile.name);
    const displayTitle = isBook
      ? `${cleanFileTitle} — ${cleanBookTitle}`
      : cleanFileTitle;

    applySeoMetadata({
      title: `${displayTitle} | ICSE Resources`,
      description: `Read and download ${displayTitle} for ICSE Class 10 preparation on ICSE Resources.`,
      canonicalUrl: `${SITE_ORIGIN}/?file=${encodeURIComponent(shareableId)}`,
    });
  }, [viewerFile, activeFile, activeDriveId, activeFileId, activeFileName, isBook]);

  // Reset download state when switching files or chapters
  useEffect(() => {
    setIsDownloading(false);
    setDownloadError(null);
  }, [viewerId, activeFileId]);

  // Auto-dismiss transient download error banner
  useEffect(() => {
    if (!downloadError) return;
    const timer = window.setTimeout(() => setDownloadError(null), 5000);
    return () => window.clearTimeout(timer);
  }, [downloadError]);

  // Persist chapter selection & vertically align active card inside both chapter lists
  useEffect(() => {
    if (!isBook || !viewerId || !activeFileId) return;
    saveBookChapterId(viewerId, activeFileId);

    scrollChapterIntoList(
      desktopListRef.current,
      desktopChapterRefs.current[activeChapterIndex] ?? null,
      true
    );
    scrollChapterIntoList(
      mobileListRef.current,
      mobileChapterRefs.current[activeChapterIndex] ?? null,
      false
    );
  }, [isBook, viewerId, activeFileId, activeChapterIndex]);

  // Escape key closes mobile chapter drawer first, then modal
  useEffect(() => {
    if (!viewerId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (isMobileChaptersOpen) {
          setIsMobileChaptersOpen(false);
        } else {
          closeModal();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [viewerId, isMobileChaptersOpen, closeModal]);

  // Load non-HTML/non-Markdown/non-PDF assets (images / Drive embeds) only when the active file identity changes
  useEffect(() => {
    if (!viewerId) return;

    if (isBook && chapters.length === 0) {
      setErrorMessage("This book has no chapters linked yet.");
      setStatus("error");
      return;
    }

    if (!activeFileId) return;

    let cancelled = false;
    const lower = activeFileName.toLowerCase();
    const isHtmlFile = lower.endsWith(".html") || lower.endsWith(".htm");
    const isMdFile = isMarkdownFile(activeFileName);
    const isPdfFile = lower.endsWith(".pdf");

    setImageUrl(null);
    setErrorMessage("");
    setPdfControls(null);
    setHtmlStatus("loading");
    setMarkdownStatus("loading");

    if (!activeDriveId) {
      setErrorMessage("This file has no linked Drive document yet.");
      setStatus("error");
      return;
    }

    if (isHtmlFile || isMdFile || isPdfFile) {
      setStatus("ready");
      return;
    }

    setStatus("loading");

    fetchFileEmbed(activeDriveId)
      .then((result) => {
        if (cancelled) return;
        setImageUrl(result.url);
        setStatus("ready");
      })
      .catch((error: Error) => {
        if (cancelled) return;
        setErrorMessage(error.message || "Failed to load this file.");
        setStatus("error");
      });

    return () => {
      cancelled = true;
    };
  }, [viewerId, isBook, chapters.length, activeFileId, activeDriveId, activeFileName]);

  const handlePdfControlsChange = useCallback(
    (controls: PdfControlState | null) => {
      setPdfControls(controls);
    },
    []
  );

  if (!viewerFile) return null;

  const driveId = activeDriveId;
  const activeName = activeFileName || viewerFile.name;
  const lowerName = activeName.toLowerCase();

  const isHtml = lowerName.endsWith(".html") || lowerName.endsWith(".htm");
  const isMarkdown = isMarkdownFile(activeName);
  const isPdf = lowerName.endsWith(".pdf");
  const isImage = isImageFile(activeName);

  const pdfStreamUrl = driveId
    ? `${PDF_STREAM_BASE}?id=${encodeURIComponent(driveId)}`
    : "#";

  const driveViewUrl = driveId
    ? `[https://drive.google.com/file/d/$](https://drive.google.com/file/d/$){encodeURIComponent(driveId)}/view`
    : "#";

  const htmlDownloadHref =
    isHtml && driveId
      ? `[https://icse-file-proxy2.bybro.workers.dev/file?id=$](https://icse-file-proxy2.bybro.workers.dev/file?id=$){encodeURIComponent(driveId)}&download=true`
      : "#";

  const actionsDisabled =
    !driveId ||
    status !== "ready" ||
    (isHtml && htmlStatus !== "ready") ||
    (isMarkdown && markdownStatus !== "ready");

  const downloadDisabled = actionsDisabled || isDownloading;

  async function handleDownload(event: MouseEvent<HTMLAnchorElement>) {
    if (downloadDisabled || !driveId) {
      event.preventDefault();
      return;
    }

    // Preserve standalone HTML notes download via Worker 2
    if (isHtml) {
      return;
    }

    event.preventDefault();
    setDownloadError(null);
    setIsDownloading(true);

    try {
      await triggerSecureDownload(driveId, activeName);
    } catch (err) {
      setDownloadError(
        err instanceof Error ? err.message : "Unable to start download."
      );
    } finally {
      setIsDownloading(false);
    }
  }

  const nextChapter =
    isBook && activeChapterIndex < chapters.length - 1
      ? chapters[activeChapterIndex + 1]
      : null;

  const isOnFinalPage =
    !isPdf ||
    Boolean(
      pdfControls &&
        pdfControls.numPages > 0 &&
        pdfControls.currentPage >= pdfControls.numPages
    );

  const showNextChapterPill =
    Boolean(nextChapter) && status === "ready" && isOnFinalPage;

  function selectChapter(index: number) {
    setActiveChapterIndex(index);
    setIsMobileChaptersOpen(false);
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={viewerFile.name}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[#020308]/90 p-1.5 backdrop-blur-xs sm:p-2"
      onClick={closeModal}
    >
      {/* Viewport-locked modal frame */}
      <div
        onClick={(e) => e.stopPropagation()}
        className="relative flex h-full w-full max-w-full flex-col overflow-hidden rounded-xl border border-[#161d30] bg-[#05070d] shadow-[0_28px_70px_-12px_rgba(0,0,0,0.95)]"
      >
        {/* ── TOP HEADER BAR ──────────────────────────────────────────────────── */}
        <header className="relative z-40 flex h-11 w-full max-w-full shrink-0 items-center justify-between gap-2 border-b border-[#131826] bg-[#070a12] px-3">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {isBook && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-emerald-300 ring-1 ring-inset ring-emerald-400/30">
                <BookOpen className="h-3 w-3"/>
                <span>
                  CH {activeChapterIndex + 1}/{chapters.length}
                </span>
              </span>
            )}
            <h1 className="min-w-0 flex-1 truncate text-xs font-semibold text-slate-100 sm:text-sm">
              {isBook
                ? `${stripFileExtension(viewerFile.name)} — ${stripFileExtension(activeName)}`
                : viewerFile.name}
            </h1>
          </div>

          <button
            type="button"
            onClick={closeModal}
            aria-label="Close viewer"
            title="Close (Esc)"
            className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-[#0e1424] hover:text-slate-100"
          >
            <X className="h-4 w-4"/>
          </button>
        </header>

        {/* ── MAIN BODY ──────────────────────────────────────────────────────── */}
        <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          {/* ── DESKTOP LEFT BOOK CHAPTER SIDEBAR (>= md) ────────────────────── */}
          {isBook && chapters.length > 0 && (
            <aside className="absolute inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-[#131826] bg-[#070a12] md:flex">
              <div className="flex shrink-0 items-center justify-between border-b border-[#131826] px-3 py-2.5">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-200">
                  <BookOpen className="h-3.5 w-3.5 text-emerald-400"/>
                  <span>Chapters ({chapters.length})</span>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => selectChapter(Math.max(0, activeChapterIndex - 1))}
                    disabled={activeChapterIndex <= 0}
                    title="Previous chapter"
                    className="rounded p-1 text-slate-400 transition-colors hover:bg-[#0e1424] hover:text-slate-100 disabled:opacity-35"
                  >
                    <ChevronLeft className="h-3.5 w-3.5"/>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      selectChapter(Math.min(chapters.length - 1, activeChapterIndex + 1))
                    }
                    disabled={activeChapterIndex >= chapters.length - 1}
                    title="Next chapter"
                    className="rounded p-1 text-slate-400 transition-colors hover:bg-[#0e1424] hover:text-slate-100 disabled:opacity-35"
                  >
                    <ChevronRight className="h-3.5 w-3.5"/>
                  </button>
                </div>
              </div>

              <div
                ref={desktopListRef}
                className="relative flex-1 space-y-1.5 overflow-y-auto p-2.5"
              >
                {chapters.map((chapter, idx) => {
                  const isActive = idx === activeChapterIndex;
                  return (
                    <button
                      key={chapter.id}
                      ref={(el) => {
                        desktopChapterRefs.current[idx] = el;
                      }}
                      type="button"
                      onClick={() => selectChapter(idx)}
                      className={`group flex w-full items-start gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors ${
                        isActive
                          ? "border-accent-indigo/60 bg-accent-indigo/15 text-white shadow-xs"
                          : "border-[#141a2b] bg-[#090d18] text-slate-300 hover:border-[#222d4a] hover:bg-[#0e1424] hover:text-white"
                      }`}
                    >
                      <span
                        className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold tabular-nums ${
                          isActive
                            ? "bg-accent-indigo text-white"
                            : "bg-white/5 text-slate-400 group-hover:text-slate-200"
                        }`}
                      >
                        {String(idx + 1).padStart(2, "0")}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="line-clamp-2 block text-xs font-medium leading-snug">
                          {stripFileExtension(chapter.name)}
                        </span>
                        {chapter.sizeLabel && (
                          <span className="mt-0.5 block text-[10px] text-slate-500">
                            {chapter.sizeLabel}
                          </span>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </aside>
          )}

          {/* ── PREVIEW AREA ──────────────────────────────────────────────────── */}
          <div
            className={`relative h-full w-full min-h-0 min-w-0 overflow-hidden bg-[#05070d] pb-[52px] md:pb-0 md:pr-28 ${
              isBook && chapters.length > 0 ? "md:pl-64" : ""
            }`}
          >
            {status === "loading" && (
              <div className="flex h-full flex-col items-center justify-center gap-2 text-slate-400">
                <Loader2 className="h-6 w-6 animate-spin text-accent-indigo-soft"/>
                <p className="text-sm">Loading preview…</p>
              </div>
            )}

            {status === "error" && (
              <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-slate-400">
                <AlertTriangle className="h-6 w-6 text-danger"/>
                <p className="text-sm">{errorMessage}</p>
              </div>
            )}

            {status === "ready" && activeFile && (
              <>
                {isHtml && driveId ? (
                  <HtmlNotesViewer
                    key={`${activeFile.id}-${driveId}`}
                    driveId={driveId}
                    fileName={activeFile.name}
                    onStatusChange={setHtmlStatus}
                  />
                ) : isMarkdown && driveId ? (
                  <MarkdownNotesViewer
                    key={`${activeFile.id}-${driveId}`}
                    driveId={driveId}
                    fileName={activeFile.name}
                    onStatusChange={setMarkdownStatus}
                  />
                ) : isImage && imageUrl ? (
                  <div className="flex h-full items-center justify-center overflow-auto p-4">
                    <img
                      src={imageUrl}
                      alt={activeFile.name}
                      className="max-h-full max-w-full rounded-lg border border-[#141a2b] object-contain"
                    />
                  </div>
                ) : isPdf && driveId ? (
                  <PdfCanvasViewer
                    key={`${activeFile.id}-${driveId}`}
                    url={pdfStreamUrl}
                    fileName={activeFile.name}
                    onControlsChange={handlePdfControlsChange}
                  />
                ) : (
                  <iframe
                    key={`${activeFile.id}-${driveId}`}
                    src={`[https://drive.google.com/file/d/$](https://drive.google.com/file/d/$){encodeURIComponent(driveId)}/preview`}
                    title={activeFile.name}
                    className="h-full w-full border-0 bg-[#05070d]"
                  />
                )}
              </>
            )}

            {/* Download error toast */}
            {downloadError && (
              <div className="absolute inset-x-0 top-3 z-30 flex justify-center px-3 md:pr-32">
                <div className="flex max-w-md items-center gap-2 rounded-lg border border-red-500/40 bg-[#140a10]/95 px-3 py-2 text-xs text-red-200 shadow-lg backdrop-blur-md">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-red-400"/>
                  <span className="flex-1">{downloadError}</span>
                  <button
                    type="button"
                    onClick={() => setDownloadError(null)}
                    aria-label="Dismiss download error"
                    className="rounded p-0.5 text-red-300/80 hover:text-white"
                  >
                    <X className="h-3.5 w-3.5"/>
                  </button>
                </div>
              </div>
            )}

            {/* Quick "Next Chapter" pill on final page */}
            {showNextChapterPill && nextChapter && (
              <div className="pointer-events-none absolute inset-x-0 bottom-[62px] z-20 flex justify-center px-3 md:bottom-4 md:pr-32">
                <button
                  type="button"
                  onClick={() => selectChapter(activeChapterIndex + 1)}
                  className="pointer-events-auto flex max-w-full items-center gap-2 rounded-full border border-accent-indigo/50 bg-[#0b1020]/95 px-3.5 py-2 text-xs font-medium text-slate-100 shadow-[0_10px_28px_rgba(0,0,0,0.75)] backdrop-blur-md transition-colors hover:border-accent-indigo hover:bg-[#121a33]"
                >
                  <span className="truncate">
                    Next: {stripFileExtension(nextChapter.name)}
                  </span>
                  <ArrowRight className="h-3.5 w-3.5 shrink-0 text-accent-indigo-soft"/>
                </button>
              </div>
            )}
          </div>

          {/* ── DESKTOP RIGHT CONTROLS SIDEBAR (>= md) ────────────────────────── */}
          <aside className="absolute inset-y-0 right-0 z-30 hidden w-28 flex-col items-stretch gap-2.5 border-l border-[#131826] bg-[#070a12] p-2.5 md:flex">
            <a
              href={htmlDownloadHref}
              target={isHtml ? "_blank" : undefined}
              rel={isHtml ? "noreferrer noopener" : undefined}
              aria-disabled={downloadDisabled}
              onClick={handleDownload}
              className={`flex items-center justify-center gap-1.5 rounded-lg bg-gradient-to-r from-accent-indigo to-accent-violet px-2.5 py-2 text-xs font-medium text-white transition-transform hover:scale-[1.02] ${
                downloadDisabled ? "pointer-events-none opacity-40" : ""
              }`}
            >
              {isDownloading ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin"/>
              ) : (
                <Download className="h-3.5 w-3.5 shrink-0"/>
              )}
              <span>{isDownloading ? "Preparing…" : "Download"}</span>
            </a>

            <a
              href={driveViewUrl}
              target="_blank"
              rel="noreferrer noopener"
              aria-disabled={actionsDisabled}
              onClick={(event) => {
                if (actionsDisabled) event.preventDefault();
              }}
              className={`flex items-center justify-center gap-1.5 rounded-lg border border-[#161d30] bg-[#090d18] px-2.5 py-2 text-xs font-medium text-slate-300 transition-colors hover:border-accent-indigo/45 hover:bg-[#0e1424] hover:text-slate-100 ${
                actionsDisabled ? "pointer-events-none opacity-40" : ""
              }`}
            >
              <ExternalLink className="h-3.5 w-3.5 shrink-0"/>
              <span>Drive</span>
            </a>

            {isPdf && pdfControls && (
              <>
                <div className="my-0.5 h-px w-full bg-[#131826]" />

                <button
                  type="button"
                  onClick={pdfControls.rotate}
                  title={`Rotate 90° (Currently ${pdfControls.rotation}°)`}
                  className="flex items-center justify-center gap-1.5 rounded-lg border border-[#161d30] bg-[#090d18] px-2.5 py-2 text-xs font-medium text-slate-200 transition-colors hover:border-accent-indigo/45 hover:bg-[#0e1424]"
                >
                  <RotateCw className="h-3.5 w-3.5 shrink-0 text-accent-indigo-soft"/>
                  <span>Rotate</span>
                </button>

                <div className="flex items-center justify-between rounded-lg border border-[#161d30] bg-[#090d18] px-1 py-1 text-slate-200">
                  <button
                    type="button"
                    onClick={pdfControls.zoomOut}
                    disabled={pdfControls.scale <= 0.3}
                    title="Zoom out"
                    className="rounded p-1 transition-colors hover:bg-[#0e1424] disabled:opacity-40"
                  >
                    <ZoomOut className="h-3.5 w-3.5"/>
                  </button>
                  <span className="text-[11px] font-semibold tabular-nums">
                    {Math.round(pdfControls.scale * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={pdfControls.zoomIn}
                    disabled={pdfControls.scale >= 4}
                    title="Zoom in"
                    className="rounded p-1 transition-colors hover:bg-[#0e1424] disabled:opacity-40"
                  >
                    <ZoomIn className="h-3.5 w-3.5"/>
                  </button>
                </div>

                <div className="flex items-center justify-between rounded-lg border border-[#161d30] bg-[#090d18] px-1 py-1 text-slate-200">
                  <button
                    type="button"
                    onClick={pdfControls.prevPage}
                    disabled={pdfControls.currentPage <= 1}
                    title="Previous page"
                    className="rounded p-1 transition-colors hover:bg-[#0e1424] disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5"/>
                  </button>
                  <span className="text-[11px] font-semibold tabular-nums">
                    {pdfControls.currentPage}/{pdfControls.numPages}
                  </span>
                  <button
                    type="button"
                    onClick={pdfControls.nextPage}
                    disabled={pdfControls.currentPage >= pdfControls.numPages}
                    title="Next page"
                    className="rounded p-1 transition-colors hover:bg-[#0e1424] disabled:opacity-40"
                  >
                    <ChevronRight className="h-3.5 w-3.5"/>
                  </button>
                </div>
              </>
            )}
          </aside>

          {/* ── MOBILE BOTTOM BAR (< md) ──────────────────────────────────────── */}
          <div className="absolute inset-x-0 bottom-0 z-30 flex items-center justify-between gap-1 border-t border-[#131826] bg-[#070a12] px-1.5 py-2 sm:gap-1.5 sm:px-2.5 md:hidden">
            <div className="flex min-w-0 items-center gap-1 sm:gap-1.5">
              {isBook && chapters.length > 0 && (
                <button
                  type="button"
                  onClick={() => setIsMobileChaptersOpen((prev) => !prev)}
                  aria-expanded={isMobileChaptersOpen}
                  aria-label="Open chapters"
                  className={`flex shrink-0 items-center gap-1 rounded-lg border px-1.5 py-1.5 text-xs font-medium transition-colors sm:gap-1.5 sm:px-2.5 ${
                    isMobileChaptersOpen
                      ? "border-emerald-400/60 bg-emerald-500/20 text-emerald-200"
                      : "border-[#161d30] bg-[#090d18] text-slate-200 active:bg-[#0e1424]"
                  }`}
                >
                  <BookOpen className="h-3.5 w-3.5 shrink-0 text-emerald-400"/>
                  <span>Chapters</span>
                </button>
              )}

              {isPdf && pdfControls && (
                <>
                  <div className="flex items-center gap-0.5 rounded-lg border border-[#161d30] bg-[#090d18] px-0.5 py-1 text-xs text-slate-200 sm:px-1">
                    <button
                      type="button"
                      onClick={pdfControls.prevPage}
                      disabled={pdfControls.currentPage <= 1}
                      className="p-1 disabled:opacity-40"
                      aria-label="Previous page"
                    >
                      <ChevronLeft className="h-3.5 w-3.5"/>
                    </button>
                    <span className="px-0.5 font-medium tabular-nums">
                      {pdfControls.currentPage}/{pdfControls.numPages}
                    </span>
                    <button
                      type="button"
                      onClick={pdfControls.nextPage}
                      disabled={pdfControls.currentPage >= pdfControls.numPages}
                      className="p-1 disabled:opacity-40"
                      aria-label="Next page"
                    >
                      <ChevronRight className="h-3.5 w-3.5"/>
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={pdfControls.rotate}
                    title="Rotate 90°"
                    aria-label="Rotate"
                    className="flex items-center gap-1 rounded-lg border border-[#161d30] bg-[#090d18] px-1.5 py-1.5 text-xs font-medium text-slate-200 active:bg-[#0e1424] sm:px-2"
                  >
                    <RotateCw className="h-3.5 w-3.5 shrink-0 text-accent-indigo-soft"/>
                    {!isBook && <span>Rotate</span>}
                  </button>
                </>
              )}
            </div>

            <div className="ml-auto flex shrink-0 items-center gap-1 sm:gap-1.5">
              <a
                href={driveViewUrl}
                target="_blank"
                rel="noreferrer noopener"
                title="Open in Google Drive"
                aria-label="Open in Google Drive"
                aria-disabled={actionsDisabled}
                onClick={(event) => {
                  if (actionsDisabled) event.preventDefault();
                }}
                className={`flex items-center gap-1 rounded-lg border border-[#161d30] bg-[#090d18] px-1.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-accent-indigo/45 hover:bg-[#0e1424] hover:text-slate-100 sm:px-2.5 ${
                  actionsDisabled ? "pointer-events-none opacity-40" : ""
                }`}
              >
                <ExternalLink className="h-3.5 w-3.5 shrink-0 text-accent-indigo-soft"/>
                <span className="whitespace-nowrap">Google Drive</span>
              </a>

              <a
                href={htmlDownloadHref}
                target={isHtml ? "_blank" : undefined}
                rel={isHtml ? "noreferrer noopener" : undefined}
                title="Download"
                aria-label="Download"
                aria-disabled={downloadDisabled}
                onClick={handleDownload}
                className={`flex items-center gap-1 rounded-lg bg-gradient-to-r from-accent-indigo to-accent-violet px-1.5 py-1.5 text-xs font-medium text-white transition-transform hover:scale-[1.02] sm:px-2.5 ${
                  downloadDisabled ? "pointer-events-none opacity-40" : ""
                }`}
              >
                {isDownloading ? (
                  <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin"/>
                ) : (
                  <Download className="h-3.5 w-3.5 shrink-0"/>
                )}
                <span className="whitespace-nowrap">
                  {isDownloading ? "Preparing…" : "Download"}
                </span>
              </a>
            </div>
          </div>

          {/* ── MOBILE RIGHT-SIDE CHAPTER DRAWER (< md) ───────────────────────── */}
          {isBook && chapters.length > 0 && (
            <div
              aria-hidden={!isMobileChaptersOpen}
              className={`absolute inset-0 z-40 overflow-hidden md:hidden ${
                isMobileChaptersOpen ? "pointer-events-auto" : "pointer-events-none"
              }`}
            >
              {/* Fading backdrop */}
              <div
                onClick={() => setIsMobileChaptersOpen(false)}
                aria-hidden="true"
                className={`absolute inset-0 bg-black/65 backdrop-blur-xs transition-opacity duration-300 ease-out ${
                  isMobileChaptersOpen ? "opacity-100" : "opacity-0"
                }`}
              />

              {/* Sliding right drawer */}
              <aside
                className={`absolute inset-y-0 right-0 z-10 flex w-72 max-w-[82vw] flex-col border-l border-[#161d30] bg-[#070a12] shadow-2xl transition-transform duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] will-change-transform ${
                  isMobileChaptersOpen ? "translate-x-0" : "translate-x-full"
                }`}
              >
                <div className="flex shrink-0 items-center justify-between border-b border-[#131826] px-3.5 py-2.5">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-100">
                    <BookOpen className="h-3.5 w-3.5 text-emerald-400"/>
                    <span>
                      Chapters ({activeChapterIndex + 1}/{chapters.length})
                    </span>
                  </div>
                  <button
                    type="button"
                    tabIndex={isMobileChaptersOpen ? 0 : -1}
                    onClick={() => setIsMobileChaptersOpen(false)}
                    aria-label="Close chapters drawer"
                    className="rounded-lg p-1 text-slate-400 hover:bg-[#0e1424] hover:text-slate-100"
                  >
                    <X className="h-4 w-4"/>
                  </button>
                </div>

                <div
                  ref={mobileListRef}
                  className="relative flex-1 space-y-1.5 overflow-y-auto p-2.5"
                >
                  {chapters.map((chapter, idx) => {
                    const isActive = idx === activeChapterIndex;
                    return (
                      <button
                        key={chapter.id}
                        ref={(el) => {
                          mobileChapterRefs.current[idx] = el;
                        }}
                        type="button"
                        tabIndex={isMobileChaptersOpen ? 0 : -1}
                        onClick={() => selectChapter(idx)}
                        className={`flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors ${
                          isActive
                            ? "border-accent-indigo/60 bg-accent-indigo/15 text-white"
                            : "border-[#141a2b] bg-[#090d18] text-slate-300 active:bg-[#0e1424]"
                        }`}
                      >
                        <span
                          className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold tabular-nums ${
                            isActive
                              ? "bg-accent-indigo text-white"
                              : "bg-white/5 text-slate-400"
                          }`}
                        >
                          {String(idx + 1).padStart(2, "0")}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="line-clamp-2 block text-xs font-medium leading-snug">
                            {stripFileExtension(chapter.name)}
                          </span>
                          {chapter.sizeLabel && (
                            <span className="mt-0.5 block text-[10px] text-slate-500">
                              {chapter.sizeLabel}
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </aside>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}