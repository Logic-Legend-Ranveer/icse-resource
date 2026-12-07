import { useMemo } from "react";
import { ChevronRight, Home } from "lucide-react";
import { countFiles } from "../../lib/fileTree";
import type { FileItem } from "../../types";
import FileRow from "./FileRow";

interface FileExplorerProps {
  rootItems: FileItem[];
  rootLabel: string;
  path: FileItem[];
  onOpenFolder: (item: FileItem) => void;
  onGoToCrumb: (index: number) => void;
  onOpenFile: (item: FileItem) => void;
  selectionMode?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (item: FileItem) => void;
}

export default function FileExplorer({
  rootItems,
  rootLabel,
  path,
  onOpenFolder,
  onGoToCrumb,
  onOpenFile,
  selectionMode,
  selectedIds,
  onToggleSelect,
}: FileExplorerProps) {
  const currentItems = useMemo<FileItem[]>(() => {
    if (path.length === 0) return rootItems;
    return path[path.length - 1].children ?? [];
  }, [path, rootItems]);

  const totalResources = useMemo(() => countFiles(currentItems), [currentItems]);

  const countLabel = selectionMode
    ? `${totalResources} ${totalResources === 1 ? "quiz" : "quizzes"}`
    : `${totalResources} ${totalResources === 1 ? "resource" : "resources"}`;

  return (
    <section className="mt-8">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-400">
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => onGoToCrumb(-1)}
            className="flex items-center gap-1.5 rounded-md px-2 py-1 transition-colors hover:bg-surface-hover hover:text-white cursor-pointer"
          >
            <Home className="h-3.5 w-3.5 text-violet-400" />
            {rootLabel}
          </button>
          {path.map((crumb, index) => {
            const isLastCrumb = index === path.length - 1;
            return (
              <span key={crumb.id} className="flex items-center gap-1">
                <ChevronRight className="h-3.5 w-3.5 text-slate-600" />
                <button
                  type="button"
                  onClick={() => onGoToCrumb(index)}
                  className={`rounded-md px-2 py-1 transition-colors hover:bg-surface-hover hover:text-white cursor-pointer ${
                    isLastCrumb ? "font-medium text-slate-200" : ""
                  }`}
                >
                  {crumb.name}
                </button>
              </span>
            );
          })}
        </div>

        {totalResources > 0 && <span className="text-xs text-slate-500">{countLabel}</span>}
      </div>

      <div className="mt-3 flex flex-col gap-2">
        {currentItems.length === 0 ? (
          <p className="card-surface rounded-xl border px-4 py-8 text-center text-sm text-slate-400">
            This folder is empty.
          </p>
        ) : (
          currentItems.map((item, index) => (
            <FileRow
              key={item.id}
              item={item}
              onOpenFolder={onOpenFolder}
              onOpenFile={onOpenFile}
              isLast={index === currentItems.length - 1}
              selectionMode={selectionMode}
              isSelected={selectedIds?.has(item.id)}
              onToggleSelect={onToggleSelect}
            />
          ))
        )}
      </div>
    </section>
  );
}