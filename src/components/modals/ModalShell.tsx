import { useEffect } from "react";
import { createPortal } from "react-dom";
import type { ReactNode } from "react";
import { X } from "lucide-react";

interface ModalShellProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  widthClassName?: string;
  heightClassName?: string;
  /** Gap between the modal and the viewport edge on every side. Defaults to 16px; the viewer uses a tighter 12px for a near-fullscreen feel. */
  paddingClassName?: string;
}

export default function ModalShell({
  title,
  onClose,
  children,
  widthClassName = "w-[95vw] max-w-2xl",
  heightClassName = "max-h-[85vh]",
  paddingClassName = "p-4",
}: ModalShellProps) {
  useEffect(() => {
    document.body.style.overflow = "hidden";
    function handleEscape(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleEscape);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", handleEscape);
    };
  }, [onClose]);

  return createPortal(
    <div className={`fixed inset-0 z-[60] flex items-center justify-center ${paddingClassName}`}>
      <div
        className="absolute inset-0 animate-fade-in bg-[#020308]/90 backdrop-blur-xs"
        onClick={onClose}
        aria-hidden="true"
      />

      <div
        className={`relative grid ${heightClassName} ${widthClassName} animate-scale-in grid-rows-[auto_minmax(0,1fr)] overflow-hidden rounded-2xl border border-[#161d30] bg-[#05070d] shadow-[0_28px_70px_-12px_rgba(0,0,0,0.95)]`}
      >
        <div className="flex items-center justify-between gap-3 border-b border-[#131826] bg-[#070a12] px-5 py-4">
          <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-slate-100">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-[#0e1424] hover:text-slate-100"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 bg-[#05070d]">{children}</div>
      </div>
    </div>,
    document.body
  );
}