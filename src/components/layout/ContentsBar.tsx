import { useMemo } from "react";
import {
  Atom,
  BookOpen,
  Briefcase,
  Calculator,
  Code2,
  Dna,
  Dumbbell,
  FlaskConical,
  Globe2,
  Landmark,
  Languages,
  Library,
  TrendingUp,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { FileItem } from "../../types";

const SUBJECT_ORDER: string[] = [
  "physics",
  "chemistry",
  "biology",
  "mathematics",
  "english",
  "english language",
  "english literature",
  "hindi",
  "history & civics",
  "geography",
  "economics",
  "commercial studies",
  "commercial applications",
  "computer applications",
  "physical education",
  "other subjects",
  "other_subjects",
  "other featured books and notes",
];

const CARD_ICONS: Record<string, LucideIcon> = {
  physics: Atom,
  chemistry: FlaskConical,
  biology: Dna,
  mathematics: Calculator,
  english: BookOpen,
  "english language": Languages,
  "english literature": Library,
  hindi: Languages,
  "history & civics": Landmark,
  geography: Globe2,
  economics: TrendingUp,
  "commercial studies": Briefcase,
  "commercial applications": Briefcase,
  "computer applications": Code2,
  "physical education": Dumbbell,
  "other subjects": BookOpen,
  other_subjects: BookOpen,
  "other featured books and notes": BookOpen,
};

const DEFAULT_BADGE = "bg-amber-500/15 text-amber-400 ring-amber-400/30";

const ICON_BADGES: Record<string, string> = {
  // STEM
  physics: "bg-indigo-500/22 text-indigo-300 ring-indigo-400/35",
  chemistry: "bg-emerald-500/22 text-emerald-300 ring-emerald-400/35",
  biology: "bg-teal-500/22 text-teal-300 ring-teal-400/35",
  mathematics: "bg-violet-500/22 text-violet-300 ring-violet-400/35",

  // Languages
  english: "bg-sky-500/22 text-sky-300 ring-sky-400/35",
  "english language": "bg-cyan-500/22 text-cyan-300 ring-cyan-400/35",
  "english literature": "bg-blue-500/22 text-blue-300 ring-blue-400/35",
  hindi: "bg-rose-500/22 text-rose-300 ring-rose-400/35",

  // Humanities
  "history & civics": "bg-amber-500/22 text-amber-300 ring-amber-400/35",
  geography: "bg-orange-500/22 text-orange-300 ring-orange-400/35",
  economics: "bg-yellow-500/22 text-yellow-300 ring-yellow-400/35",

  // Commerce, Tech & Physical Ed
  "commercial studies": "bg-purple-500/22 text-purple-300 ring-purple-400/35",
  "commercial applications": "bg-fuchsia-500/22 text-fuchsia-300 ring-fuchsia-400/35",
  "computer applications": "bg-cyan-500/22 text-cyan-300 ring-cyan-400/35",
  "physical education": "bg-lime-500/22 text-lime-300 ring-lime-400/35",

  // Other
  "other subjects": "bg-slate-500/22 text-slate-300 ring-slate-400/30",
  other_subjects: "bg-slate-500/22 text-slate-300 ring-slate-400/30",
};

function normalizeKey(name: string): string {
  return name.trim().toLowerCase().replace(/\s+/g, " ");
}

function sortOrderIndex(name: string): number {
  const idx = SUBJECT_ORDER.indexOf(normalizeKey(name));
  return idx === -1 ? SUBJECT_ORDER.length : idx;
}

function iconForCard(name: string): LucideIcon {
  return CARD_ICONS[normalizeKey(name)] ?? BookOpen;
}

function badgeForCard(name: string): string {
  return ICON_BADGES[normalizeKey(name)] ?? DEFAULT_BADGE;
}

interface ContentsBarProps {
  items: FileItem[];
  activeId: string | null;
  onSelect: (id: string) => void;
  variant: "sidebar" | "inline";
}

export default function ContentsBar({ items, activeId, onSelect, variant }: ContentsBarProps) {
  const orderedItems = useMemo(() => {
    return items
      .map((item, index) => ({ item, index, rank: sortOrderIndex(item.name) }))
      .sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.index - b.index))
      .map((entry) => entry.item);
  }, [items]);

  if (orderedItems.length === 0) return null;

  if (variant === "sidebar") {
    return (
      <aside className="fixed bottom-0 left-0 top-[108px] z-40 hidden w-73 flex-col gap-2 overflow-y-auto border-r border-border midnight/60 backdrop-blur-md p-3 md:flex">
        {orderedItems.map((item) => (
          <CardButton
            key={item.id}
            item={item}
            isActive={item.id === activeId}
            onClick={() => onSelect(item.id)}
            orientation="vertical"
          />
        ))}
      </aside>
    );
  }

  return (
    <div className="-mx-4 mt-6 flex gap-2 overflow-x-auto px-4 pb-1 sm:-mx-6 sm:px-6 md:hidden">
      {orderedItems.map((item) => (
        <CardButton
          key={item.id}
          item={item}
          isActive={item.id === activeId}
          onClick={() => onSelect(item.id)}
          orientation="horizontal"
        />
      ))}
    </div>
  );
}

function CardButton({
  item,
  isActive,
  onClick,
  orientation,
}: {
  item: FileItem;
  isActive: boolean;
  onClick: () => void;
  orientation: "vertical" | "horizontal";
}) {
  const Icon = iconForCard(item.name);
  const badgeClass = badgeForCard(item.name);

  return (
    <button
      type="button"
      onClick={onClick}
      className={`group flex shrink-0 items-center gap-3 rounded-xl border px-3 py-2 text-left text-sm font-medium transition-colors cursor-pointer ${
        orientation === "horizontal" ? "min-w-[10rem]" : "w-full"
      } ${
        isActive
          ? "border-accent-violet/50 bg-accent-violet/12 text-white"
          : "border-accent-violet/20 bg-surface text-slate-300 hover:border-accent-violet/35 hover:bg-surface-hover hover:text-white"
      }`}
    >
      <span
        className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset transition-colors ${
          isActive
            ? "bg-accent-violet/20 text-accent-violet-soft ring-accent-violet/35"
            : badgeClass
        }`}
      >
        <Icon className="h-3.5 w-3.5" />
      </span>
      <span className="truncate">{item.name}</span>
    </button>
  );
}
