import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, Loader2 } from "lucide-react";
import { UIProvider, useUI } from "./context/UIContext";
import { TAB_LABELS } from "./data/tabs";
import type { TabId, TreeTabId } from "./data/tabs";
import { TAB_SOURCE_FOLDER_NAME } from "./data/tabs";
import type { FileItem } from "./types";
import { fetchFilesJson, fetchQuizManifest, fetchSynonyms, fetchExceptions } from "./lib/api";
import {
  buildQuizTree,
  countFiles,
  findFolderChildren,
  getRecentRawFiles,
  normalizeFileTree,
  stripFileExtension,
} from "./lib/fileTree";
import {
  loadRecentHistory,
  pushRecentHistory,
  pushRecentQuizBundle,
  saveBookChapterId,
  saveRecentHistory,
} from "./lib/recentHistory";
import type { RecentHistoryEntry } from "./lib/recentHistory";
import { buildSearchIndex, buildTermGroups, matchesTermGroups } from "./lib/search";
import type { SearchEntry } from "./lib/search";
import Navbar from "./components/layout/Navbar";
import MobileTabDrawer from "./components/layout/MobileTabDrawer";
import ContentsBar from "./components/layout/ContentsBar";
import Hero from "./components/workspace/Hero";
import ContinueSection from "./components/workspace/ContinueSection";
import FileExplorer from "./components/workspace/FileExplorer";
import SearchResultsView from "./components/workspace/SearchResultsView";
import AboutPanel from "./components/workspace/AboutPanel";
import RecentAdditionsButton from "./components/floating/RecentAdditionsButton";
import QuizSelectionBar from "./components/floating/QuizSelectionBar";
import ViewerModal from "./components/modals/ViewerModal";
import QuizModal from "./components/modals/QuizModal";
import RecentAdditionsModal from "./components/modals/RecentAdditionsModal";
import ConstellationBackground from "./components/layout/ConstellationBackground";

const DEFAULT_TAB_ID: TabId = "syllabus";
const SITE_ORIGIN = "https://icse-resource.pages.dev";
const DEFAULT_TITLE = "Class 10 ICSE Resources";
const DEFAULT_DESCRIPTION =
  "Download 5000+ free ICSE Class 10 notes, worksheets, book solutions, PYQs, and practice quizzes — organized by subject in one place.";

const INDEXABLE_TAB_IDS: TreeTabId[] = [
  "syllabus",
  "study",
  "pyq-prelims",
  "official-cisce-resources",
  "book-solutions",
];

const EMPTY_TREES: Record<TreeTabId, FileItem[]> = {
  syllabus: [],
  study: [],
  quizzes: [],
  "pyq-prelims": [],
  "official-cisce-resources": [],
  "book-solutions": [],
};

type DataStatus = "loading" | "ready" | "error";

interface ResolvedDeepLink {
  tabId: TreeTabId;
  ancestors: FileItem[];
  targetItem: FileItem;
  chapterItem?: FileItem;
}

function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  const sliced = text.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const clean = lastSpace > Math.floor(maxLen * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${clean.replace(/[\s\-–—:,;|]+$/, "")}…`;
}

function buildSeoTitle(rawName: string): string {
  const suffix = " | ICSE Resources";
  const maxNameLen = 60 - suffix.length; // 43 chars max so total <= 60
  const cleanName = truncateText(stripFileExtension(rawName), maxNameLen);
  return `${cleanName}${suffix}`;
}

function buildSeoDescription(rawName: string, tabName: string, subjectName?: string): string {
  const cleanName = stripFileExtension(rawName);
  const category = [tabName, subjectName].filter(Boolean).join(" · ");
  const rawDesc = category
    ? `Free ICSE Class 10 ${category}: ${cleanName}. View and download study material without ads.`
    : `Free ICSE Class 10 resource: ${cleanName}. View and download study material without ads.`;

  return truncateText(rawDesc, 155);
}

function findIndexableItemByParam(
  trees: Record<TreeTabId, FileItem[]>,
  fileParam: string
): ResolvedDeepLink | null {
  const needle = fileParam.trim();
  if (!needle) return null;

  function searchNodes(
    nodes: FileItem[],
    tabId: TreeTabId,
    ancestors: FileItem[]
  ): ResolvedDeepLink | null {
    for (const node of nodes) {
      if (node.type === "book") {
        const chapters = node.children ?? [];
        const matchedChapter = chapters.find(
          (ch) => ch.driveId === needle || ch.id === needle
        );
        if (matchedChapter) {
          return {
            tabId,
            ancestors,
            targetItem: node,
            chapterItem: matchedChapter,
          };
        }
        if (node.driveId === needle || node.id === needle) {
          return {
            tabId,
            ancestors,
            targetItem: node,
          };
        }
        continue;
      }

      if (node.type === "folder") {
        const found = searchNodes(node.children ?? [], tabId, [...ancestors, node]);
        if (found) return found;
        continue;
      }

      if (node.driveId === needle || node.id === needle) {
        return {
          tabId,
          ancestors,
          targetItem: node,
        };
      }
    }
    return null;
  }

  for (const tabId of INDEXABLE_TAB_IDS) {
    const found = searchNodes(trees[tabId] ?? [], tabId, []);
    if (found) return found;
  }
  return null;
}

function upsertMetaTag(attrName: "name" | "property", attrValue: string, content: string) {
  let tag = document.querySelector(`meta[${attrName}="${attrValue}"]`);
  if (!tag) {
    tag = document.createElement("meta");
    tag.setAttribute(attrName, attrValue);
    document.head.appendChild(tag);
  }
  tag.setAttribute("content", content);
}

export function applySeoMetadata({
  title,
  description,
  canonicalUrl,
}: {
  title: string;
  description: string;
  canonicalUrl: string;
}) {
  document.title = title;

  upsertMetaTag("name", "title", title);
  upsertMetaTag("name", "description", description);
  upsertMetaTag("property", "og:url", canonicalUrl);
  upsertMetaTag("property", "og:title", title);
  upsertMetaTag("property", "og:description", description);
  upsertMetaTag("property", "twitter:url", canonicalUrl);
  upsertMetaTag("property", "twitter:title", title);
  upsertMetaTag("property", "twitter:description", description);

  let canonical = document.querySelector('link[rel="canonical"]');
  if (!canonical) {
    canonical = document.createElement("link");
    canonical.setAttribute("rel", "canonical");
    document.head.appendChild(canonical);
  }
  canonical.setAttribute("href", canonicalUrl);
}

function AppShell() {
  const { activeModal, viewerFile, openViewer, openQuiz, closeModal } = useUI();
  const heroSearchRef = useRef<HTMLInputElement>(null);
  const initialDeepLinkHandledRef = useRef(false);
  const wasViewerOpenRef = useRef(false);

  const [dataStatus, setDataStatus] = useState<DataStatus>("loading");
  const [dataError, setDataError] = useState("");
  const [contentTrees, setContentTrees] = useState<Record<TreeTabId, FileItem[]>>(EMPTY_TREES);
  const [recentFiles, setRecentFiles] = useState<FileItem[]>([]);
  const [continueHistory, setContinueHistory] = useState<RecentHistoryEntry[]>(() => loadRecentHistory());
  const [synonyms, setSynonyms] = useState<Record<string, string[]>>({});
  const [exceptions, setExceptions] = useState<Record<string, string[]>>({});
  const [activeTabId, setActiveTabId] = useState<TabId>(DEFAULT_TAB_ID);
  const [explorerPath, setExplorerPath] = useState<FileItem[]>([]);
  const [selectedQuizIds, setSelectedQuizIds] = useState<Set<string>>(new Set());
  const [searchQuery, setSearchQuery] = useState("");

  useEffect(() => {
    let cancelled = false;
    Promise.all([fetchFilesJson(), fetchQuizManifest(), fetchSynonyms(), fetchExceptions()])
      .then(([rawFiles, rawQuizzes, syn, exps]) => {
        if (cancelled) return;
        const normalizedRoot = normalizeFileTree(rawFiles);
        setContentTrees({
          syllabus: findFolderChildren(normalizedRoot, TAB_SOURCE_FOLDER_NAME.syllabus),
          study: findFolderChildren(normalizedRoot, TAB_SOURCE_FOLDER_NAME.study),
          "pyq-prelims": findFolderChildren(normalizedRoot, TAB_SOURCE_FOLDER_NAME["pyq-prelims"]),
          "official-cisce-resources": findFolderChildren(normalizedRoot, TAB_SOURCE_FOLDER_NAME["official-cisce-resources"]),
          "book-solutions": findFolderChildren(normalizedRoot, TAB_SOURCE_FOLDER_NAME["book-solutions"]),
          quizzes: buildQuizTree(rawQuizzes),
        });
        setRecentFiles(normalizeFileTree(getRecentRawFiles(rawFiles, 5)));
        setSynonyms(syn);
        setExceptions(exps);
        setDataStatus("ready");
      })
      .catch((err: Error) => {
        if (cancelled) return;
        setDataError(err.message || "Failed to load site content.");
        setDataStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const openResolvedDeepLink = useCallback(
    (resolved: ResolvedDeepLink) => {
      setSearchQuery("");
      setActiveTabId(resolved.tabId);
      setExplorerPath(resolved.ancestors);
      if (resolved.chapterItem) {
        saveBookChapterId(resolved.targetItem.id, resolved.chapterItem.id);
      }
      openViewer(resolved.targetItem);
    },
    [openViewer]
  );

  // Open ?file=<driveId> deep link on initial load once trees are ready
  useEffect(() => {
    if (dataStatus !== "ready" || initialDeepLinkHandledRef.current) return;
    initialDeepLinkHandledRef.current = true;

    const fileParam = new URLSearchParams(window.location.search).get("file");
    if (!fileParam) {
      applySeoMetadata({
        title: DEFAULT_TITLE,
        description: DEFAULT_DESCRIPTION,
        canonicalUrl: `${SITE_ORIGIN}/`,
      });
      return;
    }

    const resolved = findIndexableItemByParam(contentTrees, fileParam);
    if (resolved) {
      openResolvedDeepLink(resolved);
    }
  }, [dataStatus, contentTrees, openResolvedDeepLink]);

  // Sync browser Back / Forward navigation with ?file= deep links
  useEffect(() => {
    if (dataStatus !== "ready") return;

    function handlePopState() {
      const fileParam = new URLSearchParams(window.location.search).get("file");
      if (!fileParam) {
        wasViewerOpenRef.current = false;
        if (activeModal === "viewer") {
          closeModal();
        }
        applySeoMetadata({
          title: DEFAULT_TITLE,
          description: DEFAULT_DESCRIPTION,
          canonicalUrl: `${SITE_ORIGIN}/`,
        });
        return;
      }

      const resolved = findIndexableItemByParam(contentTrees, fileParam);
      if (resolved) {
        openResolvedDeepLink(resolved);
      }
    }

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [dataStatus, contentTrees, activeModal, closeModal, openResolvedDeepLink]);

  // Sync URL (?file=...) and per-file SEO metadata when ViewerModal opens or closes
  useEffect(() => {
    if (dataStatus !== "ready") return;

    if (activeModal === "viewer" && viewerFile) {
      wasViewerOpenRef.current = true;

      const currentParams = new URLSearchParams(window.location.search);
      const currentFileParam = currentParams.get("file");
      const currentResolved = currentFileParam
        ? findIndexableItemByParam(contentTrees, currentFileParam)
        : null;

      const matchesCurrentParam =
        Boolean(currentFileParam) && currentResolved?.targetItem.id === viewerFile.id;

      const effectiveId = matchesCurrentParam
        ? currentFileParam!
        : viewerFile.driveId || viewerFile.id;

      const resolved = matchesCurrentParam
        ? currentResolved
        : findIndexableItemByParam(contentTrees, effectiveId);

      if (!matchesCurrentParam && effectiveId) {
        currentParams.set("file", effectiveId);
        const nextUrl = `${window.location.pathname}?${currentParams.toString()}`;
        window.history.pushState({}, "", nextUrl);
      }

      const displayItem = resolved?.chapterItem ?? resolved?.targetItem ?? viewerFile;
      const tabName = resolved ? TAB_LABELS[resolved.tabId] : TAB_LABELS[activeTabId];
      const subjectName = resolved?.ancestors[0]?.name;

      const title = buildSeoTitle(displayItem.name);
      const description = buildSeoDescription(displayItem.name, tabName, subjectName);
      const canonicalUrl = effectiveId
        ? `${SITE_ORIGIN}/?file=${encodeURIComponent(effectiveId)}`
        : `${SITE_ORIGIN}/`;

      applySeoMetadata({ title, description, canonicalUrl });
      return;
    }

    if (wasViewerOpenRef.current) {
      wasViewerOpenRef.current = false;
      const currentParams = new URLSearchParams(window.location.search);
      if (currentParams.has("file")) {
        currentParams.delete("file");
        const nextSearch = currentParams.toString();
        const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ""}`;
        window.history.pushState({}, "", nextUrl);
      }

      applySeoMetadata({
        title: DEFAULT_TITLE,
        description: DEFAULT_DESCRIPTION,
        canonicalUrl: `${SITE_ORIGIN}/`,
      });
    }
  }, [dataStatus, activeModal, viewerFile, contentTrees, activeTabId]);

  useEffect(() => {
    setSelectedQuizIds(new Set());
  }, [activeTabId, explorerPath]);

  const handleFocusSearch = useCallback(() => {
    if (activeTabId === "about") {
      setActiveTabId(DEFAULT_TAB_ID);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
    requestAnimationFrame(() => {
      heroSearchRef.current?.focus();
    });
  }, [activeTabId]);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        handleFocusSearch();
        return;
      }
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === "INPUT" ||
        target?.tagName === "TEXTAREA" ||
        target?.isContentEditable;
      if (e.key === "/" && !isTyping && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        handleFocusSearch();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleFocusSearch]);

  const isQuizTab = activeTabId === "quizzes";
  const searchIndex = useMemo(() => buildSearchIndex(contentTrees), [contentTrees]);
  const isSearching = searchQuery.trim().length > 0;
  const searchResults = useMemo<SearchEntry[]>(() => {
    if (!isSearching) return [];
    const termGroups = buildTermGroups(searchQuery, synonyms);
    return searchIndex
      .filter((entry) => entry.item.type !== "folder")
      .filter((entry) => (isQuizTab ? entry.tabId === "quizzes" : entry.tabId !== "quizzes"))
      .filter((entry) => matchesTermGroups(entry, termGroups, searchQuery, exceptions))
      .slice(0, 100);
  }, [isSearching, isQuizTab, searchQuery, synonyms, exceptions, searchIndex]);

  function openAndTrackItem(item: FileItem, tabId: string, contextLabel: string) {
    setContinueHistory((prev) => pushRecentHistory(prev, item, tabId, contextLabel));
    if (tabId === "quizzes" || Boolean(item.subject)) {
      openQuiz([item]);
    } else {
      openViewer(item);
    }
  }

  function handleOpenExplorerFile(item: FileItem) {
    const contextParts = [TAB_LABELS[activeTabId], ...explorerPath.slice(0, 2).map((p) => p.name)];
    openAndTrackItem(item, activeTabId, contextParts.join(" · "));
  }

  function handleOpenContinueEntry(entry: RecentHistoryEntry) {
    if (entry.quizItems && entry.quizItems.length > 0) {
      const subject = entry.item.subject || entry.quizItems[0]?.subject || "Quiz";
      const contextLabel = entry.contextLabel ?? `${TAB_LABELS.quizzes} · ${subject}`;
      setContinueHistory((prev) => pushRecentQuizBundle(prev, entry.quizItems!, subject, contextLabel));
      openQuiz(entry.quizItems);
      return;
    }

    openAndTrackItem(
      entry.item,
      entry.tabId ?? (entry.item.subject ? "quizzes" : activeTabId),
      entry.contextLabel ?? TAB_LABELS[activeTabId],
    );
  }

  function handleRemoveContinueEntry(id: string) {
    setContinueHistory((prev) => {
      const next = prev.filter((entry) => entry.item.id !== id);
      saveRecentHistory(next);
      return next;
    });
  }

  function handleClearContinueHistory() {
    setContinueHistory([]);
    saveRecentHistory([]);
  }

  function handleSelectTab(tabId: TabId) {
    setSearchQuery("");
    setActiveTabId(tabId);
    setExplorerPath([]);
  }

  function handleSelectCard(cardId: string) {
    setSearchQuery("");
    const card = contentsBarItems.find((c) => c.id === cardId);
    if (card) setExplorerPath([card]);
  }

  function handleOpenFolder(item: FileItem) {
    setExplorerPath((prev) => [...prev, item]);
  }

  function handleGoToCrumb(index: number) {
    setExplorerPath((prev) => prev.slice(0, index + 1));
  }

  function handleToggleQuizSelect(item: FileItem) {
    setSelectedQuizIds((prev) => {
      const next = new Set(prev);
      if (next.has(item.id)) next.delete(item.id);
      else next.add(item.id);
      return next;
    });
  }

  function handleAttemptSelectedQuizzes() {
    const selected = currentItems.filter((item) => item.type === "file" && selectedQuizIds.has(item.id));
    if (selected.length > 0) {
      const subject = selected[0]?.subject || explorerPath[0]?.name || "Quiz";
      const contextParts = [TAB_LABELS.quizzes, ...explorerPath.slice(0, 2).map((p) => p.name)];
      setContinueHistory((prev) => pushRecentQuizBundle(prev, selected, subject, contextParts.join(" · ")));
      openQuiz(selected);
    }
  }

  function handleSelectSearchResult(entry: SearchEntry) {
    if (entry.item.type === "file" || entry.item.type === "book") {
      const contextLabel = entry.breadcrumb.slice(0, 3).join(" · ");
      openAndTrackItem(entry.item, entry.tabId, contextLabel);
      return;
    }
    setSearchQuery("");
    setActiveTabId(entry.tabId);
    setExplorerPath([...entry.ancestors, entry.item]);
  }

  const tabRootItems = activeTabId === "about" ? [] : contentTrees[activeTabId] ?? [];
  const contentsBarItems = tabRootItems.filter((item) => item.type === "folder");
  const activeCardId = explorerPath[0]?.id ?? null;
  const currentItems = explorerPath.length === 0 ? tabRootItems : explorerPath[explorerPath.length - 1].children ?? [];

  const nonQuizResourceCount = useMemo(() => {
    return (Object.keys(contentTrees) as TreeTabId[])
      .filter((tabId) => tabId !== "quizzes")
      .reduce((total, tabId) => total + countFiles(contentTrees[tabId]), 0);
  }, [contentTrees]);

  const quizCount = useMemo(() => countFiles(contentTrees.quizzes), [contentTrees]);

  const showAboutOnly = activeTabId === "about" && !isSearching;

  return (
    <div className="relative isolate min-h-screen bg-midnight">
      <ConstellationBackground paused={activeModal !== null} />
      <Navbar activeTabId={activeTabId} onSelectTab={handleSelectTab} searchQuery={searchQuery} onFocusSearch={handleFocusSearch} />
      <MobileTabDrawer activeTabId={activeTabId} onSelectTab={handleSelectTab} />
      <ContentsBar variant="sidebar" items={contentsBarItems} activeId={activeCardId} onSelect={handleSelectCard} />

      <main className="pt-16 md:pl-64 md:pt-[108px]">
        <div className="mx-auto max-w-5xl px-4 pb-24 sm:px-6 lg:px-8">
          {dataStatus === "loading" && (
            <div className="flex min-h-[50vh] flex-col items-center justify-center gap-2 pt-20 text-center text-slate-500 md:pt-14">
              <Loader2 className="h-6 w-6 animate-spin text-accent-indigo-soft" />
              <p className="text-sm">Loading resources…</p>
            </div>
          )}

          {dataStatus === "error" && (
            <div className="flex min-h-[50vh] flex-col items-center justify-center gap-2 pt-20 text-center text-slate-500 md:pt-14">
              <AlertTriangle className="h-6 w-6 text-danger" />
              <p className="text-sm">{dataError}</p>
            </div>
          )}

          {dataStatus === "ready" &&
            (showAboutOnly ? (
              <AboutPanel />
            ) : (
              <>
                <Hero
                  resourceCount={isQuizTab ? quizCount : nonQuizResourceCount}
                  searchQuery={searchQuery}
                  onSearchQueryChange={setSearchQuery}
                  resultCount={isSearching ? searchResults.length : undefined}
                  inputRef={heroSearchRef}
                  isQuizTab={isQuizTab}
                />
                <ContentsBar variant="inline" items={contentsBarItems} activeId={activeCardId} onSelect={handleSelectCard} />

                {!isSearching && (
                  <ContinueSection
                    entries={continueHistory}
                    onOpenEntry={handleOpenContinueEntry}
                    onRemoveEntry={handleRemoveContinueEntry}
                    onClearAll={handleClearContinueHistory}
                  />
                )}

                {isSearching ? (
                  <SearchResultsView
                    query={searchQuery}
                    results={searchResults}
                    onSelect={handleSelectSearchResult}
                    isQuizSearch={isQuizTab}
                  />
                ) : (
                  <FileExplorer
                    rootItems={tabRootItems}
                    rootLabel={TAB_LABELS[activeTabId]}
                    path={explorerPath}
                    onOpenFolder={handleOpenFolder}
                    onGoToCrumb={handleGoToCrumb}
                    onOpenFile={handleOpenExplorerFile}
                    selectionMode={isQuizTab}
                    selectedIds={selectedQuizIds}
                    onToggleSelect={handleToggleQuizSelect}
                  />
                )}
              </>
            ))}
        </div>
      </main>

      <RecentAdditionsButton />
      {isQuizTab && !isSearching && <QuizSelectionBar count={selectedQuizIds.size} onAttempt={handleAttemptSelectedQuizzes} />}

      {activeModal === "viewer" && <ViewerModal />}
      {activeModal === "quiz" && <QuizModal />}
      {activeModal === "recent" && <RecentAdditionsModal recentFiles={recentFiles} />}
    </div>
  );
}

export default function App() {
  return (
    <UIProvider>
      <AppShell />
    </UIProvider>
  );
}