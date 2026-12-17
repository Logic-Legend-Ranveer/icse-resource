import { useMemo } from "react";
import { BookOpen, Check, ChevronRight, Eye, FileText, Folder, Image as ImageIcon } from "lucide-react";
import type { FileItem } from "../../types";
import { countFiles, getFileBadge, isImageFile, stripFileExtension } from "../../lib/fileTree";
import QuizIcon from "../icons/QuizIcon";

interface FileRowProps {
  item: FileItem;
  onOpenFolder: (item: FileItem) => void;
  onOpenFile: (item: FileItem) => void;
  isLast?: boolean;
  /** When true, clicking a file toggles selection instead of opening it (used by the Quizzes tab). */
  selectionMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (item: FileItem) => void;
}

interface RowAccent {
  border: string;
  icon: string;
}

function getFolderAccent(name: string): RowAccent {
  const n = name.toLowerCase();
  if (n.includes("physics") || n.includes("math")) {
    return {
      border: "border-indigo-400/25 hover:border-indigo-400/55",
      icon: "bg-indigo-500/15 text-indigo-300",
    };
  }
  if (n.includes("chem") || n.includes("bio") || n.includes("env")) {
    return {
      border: "border-emerald-400/25 hover:border-emerald-400/55",
      icon: "bg-emerald-500/15 text-emerald-300",
    };
  }
  if (n.includes("comp") || n.includes("robot")) {
    return {
      border: "border-cyan-400/25 hover:border-cyan-400/55",
      icon: "bg-cyan-500/15 text-cyan-300",
    };
  }
  if (n.includes("hist") || n.includes("geo") || n.includes("civ") || n.includes("econ")) {
    return {
      border: "border-amber-400/25 hover:border-amber-400/55",
      icon: "bg-amber-500/15 text-amber-300",
    };
  }
  if (n.includes("eng") || n.includes("hindi") || n.includes("lit") || n.includes("lang")) {
    return {
      border: "border-rose-400/25 hover:border-rose-400/55",
      icon: "bg-rose-500/15 text-rose-300",
    };
  }
  if (n.includes("comm") || n.includes("phys")) {
    return {
      border: "border-fuchsia-400/25 hover:border-fuchsia-400/55",
      icon: "bg-fuchsia-500/15 text-fuchsia-300",
    };
  }
  return {
    border: "border-violet-400/25 hover:border-violet-400/55",
    icon: "bg-violet-500/15 text-violet-300",
  };
}

export default function FileRow({
  item,
  onOpenFolder,
  onOpenFile,
  selectionMode,
  isSelected,
  onToggleSelect,
}: FileRowProps) {
  const isFolder = item.type === "folder";
  const isBook = item.type === "book";

  const badge = useMemo(
    () => (isFolder ? null : getFileBadge(item, selectionMode ? "quizzes" : undefined)),
    [isFolder, item, selectionMode],
  );

  const folderCount = useMemo(
    () => (isFolder || isBook ? countFiles(item.children ?? []) : 0),
    [isFolder, isBook, item.children],
  );

  const displayName = isFolder || isBook ? item.name : stripFileExtension(item.name);

  const Icon = isFolder
    ? Folder
    : isBook
      ? BookOpen
      : badge?.kind === "quiz"
        ? QuizIcon
        : isImageFile(item.name)
          ? ImageIcon
          : FileText;

  const metaLine = useMemo(() => {
    if (isFolder) {
      const countLabel =
        folderCount > 0
          ? `${folderCount} ${selectionMode ? (folderCount === 1 ? "quiz" : "quizzes") : folderCount === 1 ? "resource" : "resources"}`
          : "";
      return [countLabel, item.sizeLabel].filter(Boolean).join(" · ");
    }
    if (isBook) {
      const chapterLabel =
        folderCount > 0 ? `${folderCount} ${folderCount === 1 ? "chapter" : "chapters"}` : "";
      return [chapterLabel, item.sizeLabel].filter(Boolean).join(" · ");
    }
    return [item.sizeLabel, item.updatedAt].filter(Boolean).join(" · ");
  }, [isFolder, isBook, folderCount, selectionMode, item.sizeLabel, item.updatedAt]);

  const accent = useMemo<RowAccent>(() => {
    if (isFolder) return getFolderAccent(item.name);
    if (isBook) {
      return {
        border: "border-emerald-400/25 hover:border-emerald-400/55",
        icon: "bg-emerald-500/15 text-emerald-300",
      };
    }
    if (badge?.label === "MD") {
      return {
       border: "border-cyan-400/25 hover:border-cyan-400/55",
       icon: "bg-cyan-500/15 text-cyan-300",
     };
    }
    if (badge?.kind === "quiz") {
      return {
        border: "border-violet-400/25 hover:border-violet-400/55",
        icon: "bg-violet-500/15 text-violet-300",
      };
    }
    if (badge?.label === "HTML") {
      return {
        border: "border-amber-400/25 hover:border-amber-400/55",
        icon: "bg-amber-500/15 text-amber-300",
      };
    }
    if (isImageFile(item.name)) {
      return {
        border: "border-sky-400/25 hover:border-sky-400/55",
        icon: "bg-sky-500/15 text-sky-300",
      };
    }
    return {
      border: "border-indigo-400/22 hover:border-indigo-400/50",
      icon: "bg-white/[0.05] text-slate-300",
    };
  }, [isFolder, isBook, item.name, badge]);

  function handleClick() {
    if (isFolder) {
      onOpenFolder(item);
    } else if (selectionMode) {
      onToggleSelect?.(item);
    } else {
      onOpenFile(item);
    }
  }

  return (
    <button
      type="button"
      onClick={handleClick}
      className={`group card-surface flex w-full items-center gap-3.5 rounded-xl border px-4 py-3 text-left cursor-pointer ${
        !isFolder && selectionMode && isSelected
          ? "border-violet-400/70 !bg-[#161e36]"
          : accent.border
      }`}
    >
      <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${accent.icon}`}>
        <Icon className="h-4 w-4" />
      </span>

      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-slate-100 transition-colors group-hover:text-white">
          {displayName}
        </span>
        {metaLine && (
          <span className="mt-0.5 block truncate text-xs font-medium text-slate-400">{metaLine}</span>
        )}
      </span>

      {isFolder ? (
        <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 transition-colors group-hover:text-slate-200" />
      ) : selectionMode ? (
        <span className="flex shrink-0 items-center gap-2.5">
          {badge && (
            <span
              className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold tracking-wider ring-1 ring-inset ${badge.className}`}
            >
              {badge.label}
            </span>
          )}
          <span
            className={`flex h-5 w-5 items-center justify-center rounded-full border transition-colors ${
              isSelected
                ? "border-accent-violet bg-accent-violet text-white"
                : "border-border-strong bg-midnight group-hover:border-slate-400"
            }`}
          >
            {isSelected && <Check className="h-3 w-3 stroke-[3]" />}
          </span>
        </span>
      ) : (
        <span className="flex shrink-0 items-center gap-2.5">
          {badge && (
            <span
              className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold tracking-wider ring-1 ring-inset ${badge.className}`}
            >
              {badge.label}
            </span>
          )}
          <Eye className="h-4 w-4 text-slate-500 transition-colors group-hover:text-slate-200" />
        </span>
      )}
    </button>
  );
}