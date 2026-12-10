import type { FileItem } from "../types";

const STORAGE_KEY = "icse_continue_history_v1";
const BOOK_PROGRESS_KEY = "icse_book_progress_v1";
const MAX_ITEMS = 4;

export type HighlightColor = "yellow" | "green" | "pink";

export interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PdfHighlight {
  id: string;
  page: number;
  text: string;
  color: HighlightColor;
  /** Canonical 0°-orientation normalized rects (0..1) so highlights survive zoom & rotation */
  rects: NormalizedRect[];
  createdAt: number;
}

export interface RecentHistoryEntry {
  item: FileItem;
  quizItems?: FileItem[];
  tabId?: string;
  contextLabel?: string;
  openedAt: number;
  highlights?: PdfHighlight[];
}

function toSlimFileItem(item: FileItem): FileItem {
  const slim: FileItem = {
    id: item.id,
    name: item.name,
    type: item.type === "book" ? "book" : "file",
    driveId: item.driveId,
    sizeLabel: item.sizeLabel,
    updatedAt: item.updatedAt,
    subject: item.subject,
  };

  if (item.type === "book" && Array.isArray(item.children)) {
    slim.children = item.children.map((ch) => ({
      id: ch.id,
      name: ch.name,
      type: "file",
      driveId: ch.driveId,
      sizeLabel: ch.sizeLabel,
      updatedAt: ch.updatedAt,
    }));
  }

  return slim;
}

export function loadRecentHistory(): RecentHistoryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is RecentHistoryEntry => {
        if (!entry?.item?.id || !entry?.item?.name || typeof entry?.openedAt !== "number") {
          return false;
        }
        if (entry.quizItems !== undefined) {
          if (!Array.isArray(entry.quizItems) || entry.quizItems.length === 0) return false;
        }
        if (entry.highlights !== undefined && !Array.isArray(entry.highlights)) {
          return false;
        }
        return true;
      })
      .slice(0, MAX_ITEMS);
  } catch {
    return [];
  }
}

export function saveRecentHistory(entries: RecentHistoryEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_ITEMS)));
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export function pushRecentHistory(
  current: RecentHistoryEntry[],
  item: FileItem,
  tabId?: string,
  contextLabel?: string,
): RecentHistoryEntry[] {
  if (item.type !== "file" && item.type !== "book") return current;

  const slimItem = toSlimFileItem(item);

  const existingEntry = current.find(
    (entry) =>
      entry.item.id === slimItem.id ||
      (Boolean(slimItem.driveId) && entry.item.driveId === slimItem.driveId),
  );

  const filtered = current.filter((entry) => {
    if (entry.item.id === slimItem.id) return false;
    if (slimItem.driveId && entry.item.driveId === slimItem.driveId) return false;
    return true;
  });

  const next: RecentHistoryEntry[] = [
    {
      item: slimItem,
      tabId,
      contextLabel,
      openedAt: Date.now(),
      highlights: existingEntry?.highlights ?? [],
    },
    ...filtered,
  ].slice(0, MAX_ITEMS);

  saveRecentHistory(next);
  return next;
}

export function pushRecentQuizBundle(
  current: RecentHistoryEntry[],
  items: FileItem[],
  subject: string,
  contextLabel?: string,
): RecentHistoryEntry[] {
  const validFiles = items.filter((item) => item.type === "file");
  if (validFiles.length === 0) return current;

  if (validFiles.length === 1) {
    return pushRecentHistory(current, validFiles[0], "quizzes", contextLabel);
  }

  const slimQuizItems = validFiles.map(toSlimFileItem);
  const sortedKey = slimQuizItems
    .map((q) => q.id)
    .sort()
    .join("+");
  const bundleId = `quiz-bundle:${sortedKey}`;
  const resolvedSubject = subject.trim() || validFiles[0].subject || "Quiz";

  const bundleItem: FileItem = {
    id: bundleId,
    name: `${resolvedSubject} Quiz(${slimQuizItems.length} Chapters)`,
    type: "file",
    driveId: "",
    subject: resolvedSubject,
  };

  const filtered = current.filter((entry) => entry.item.id !== bundleId);

  const next: RecentHistoryEntry[] = [
    {
      item: bundleItem,
      quizItems: slimQuizItems,
      tabId: "quizzes",
      contextLabel,
      openedAt: Date.now(),
    },
    ...filtered,
  ].slice(0, MAX_ITEMS);

  saveRecentHistory(next);
  return next;
}

function matchesFileKey(entry: RecentHistoryEntry, fileKey: string): boolean {
  return (
    entry.item.id === fileKey ||
    entry.item.driveId === fileKey ||
    entry.item.name === fileKey
  );
}

export function getFileHighlights(fileKey: string): PdfHighlight[] {
  if (!fileKey) return [];
  const entries = loadRecentHistory();
  const match = entries.find((entry) => matchesFileKey(entry, fileKey));
  return Array.isArray(match?.highlights) ? match.highlights : [];
}

export function saveFileHighlights(
  fileKey: string,
  fileName: string,
  highlights: PdfHighlight[],
): void {
  if (!fileKey) return;
  const entries = loadRecentHistory();
  const idx = entries.findIndex((entry) => matchesFileKey(entry, fileKey));

  if (idx !== -1) {
    const updated = [...entries];
    updated[idx] = {
      ...updated[idx],
      highlights,
    };
    saveRecentHistory(updated);
    return;
  }

  const fallbackEntry: RecentHistoryEntry = {
    item: {
      id: fileKey,
      name: fileName || fileKey,
      type: "file",
      driveId: fileKey,
    },
    openedAt: Date.now(),
    highlights,
  };

  saveRecentHistory([fallbackEntry, ...entries].slice(0, MAX_ITEMS));
}

export function getSavedBookChapterId(bookId: string): string | null {
  if (!bookId) return null;
  try {
    const raw = localStorage.getItem(BOOK_PROGRESS_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, string>;
    return typeof map?.[bookId] === "string" ? map[bookId] : null;
  } catch {
    return null;
  }
}

export function saveBookChapterId(bookId: string, chapterId: string): void {
  if (!bookId || !chapterId) return;
  try {
    const raw = localStorage.getItem(BOOK_PROGRESS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Record<string, string>) : {};
    const map = parsed && typeof parsed === "object" ? parsed : {};
    map[bookId] = chapterId;
    localStorage.setItem(BOOK_PROGRESS_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-browsing errors
  }
}

export function formatRelativeTime(timestamp: number): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay === 1) return "Yesterday";
  if (diffDay < 7) return `${diffDay}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}