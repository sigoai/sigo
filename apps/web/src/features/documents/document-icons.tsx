import {
  BookOpen,
  CheckSquare,
  Code2,
  Compass,
  CreditCard,
  Database,
  FileText,
  Flag,
  Folder,
  Globe,
  Layers,
  Rocket,
  Shield,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";

import {
  Button,
  cn,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "../../ui/index.ts";

// Curated SVG icon catalog for Documents (Decision 0019: SVG icons only, no emoji; Decision 0077).

export interface DocumentIconOption {
  readonly id: string;
  readonly label: string;
}

export const DOCUMENT_ICON_OPTIONS: readonly DocumentIconOption[] = [
  { id: "file-text", label: "Document" },
  { id: "book-open", label: "Runbook" },
  { id: "credit-card", label: "Payments" },
  { id: "folder", label: "Folder" },
  { id: "rocket", label: "Launch" },
  { id: "shield", label: "Security" },
  { id: "code", label: "Code" },
  { id: "terminal", label: "Terminal" },
  { id: "compass", label: "Guide" },
  { id: "layers", label: "Architecture" },
  { id: "check-square", label: "Checklist" },
  { id: "wrench", label: "Operations" },
  { id: "sparkles", label: "Design" },
  { id: "flag", label: "Milestone" },
  { id: "globe", label: "Network" },
  { id: "database", label: "Data" },
] as const;

export function DocumentIcon({
  icon,
  className,
  strokeWidth = 1.5,
}: {
  readonly icon: string | null | undefined;
  readonly className?: string | undefined;
  readonly strokeWidth?: number | undefined;
}) {
  switch (icon) {
    case "book-open":
      return <BookOpen aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "credit-card":
      return <CreditCard aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "folder":
      return <Folder aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "rocket":
      return <Rocket aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "shield":
      return <Shield aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "code":
      return <Code2 aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "terminal":
      return <Terminal aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "compass":
      return <Compass aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "layers":
      return <Layers aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "check-square":
      return <CheckSquare aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "wrench":
      return <Wrench aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "sparkles":
      return <Sparkles aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "flag":
      return <Flag aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "globe":
      return <Globe aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    case "database":
      return <Database aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
    default:
      return <FileText aria-hidden="true" className={className} strokeWidth={strokeWidth} />;
  }
}

export function DocumentIconTileControl({
  icon,
  readOnly,
  onOpenIconPicker,
}: {
  readonly icon: string | null;
  readonly readOnly: boolean;
  readonly onOpenIconPicker?: (() => void) | undefined;
}) {
  if (icon) {
    if (readOnly || !onOpenIconPicker) {
      return (
        <span
          aria-hidden="true"
          data-slot="document-icon-tile"
          data-icon-id={icon}
          className="mb-2.5 grid size-11 flex-none place-items-center rounded-card bg-fill-regular text-fg-muted"
        >
          <DocumentIcon icon={icon} className="size-6" strokeWidth={1.2} />
        </span>
      );
    }
    return (
      <button
        type="button"
        aria-label="Change Document icon"
        data-slot="document-icon-tile"
        data-icon-id={icon}
        onClick={onOpenIconPicker}
        className="mb-2.5 grid size-11 flex-none cursor-pointer place-items-center rounded-card border-0 bg-fill-regular text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <DocumentIcon icon={icon} className="size-6" strokeWidth={1.2} />
      </button>
    );
  }
  if (readOnly || !onOpenIconPicker) return null;
  return (
    <div className="group/icon-bar mb-1 flex min-h-6 items-center">
      <button
        type="button"
        data-slot="document-add-icon-button"
        onClick={onOpenIconPicker}
        className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-inner border-0 bg-transparent px-1.5 text-caption font-medium text-fg-subtle opacity-0 outline-none group-hover/icon-bar:opacity-100 hover:bg-fill-hover hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <Sparkles aria-hidden="true" className="size-3" strokeWidth={1.5} />
        <span>Add icon</span>
      </button>
    </div>
  );
}

export interface DocumentIconDialogProps {
  readonly open: boolean;
  readonly documentTitle: string;
  readonly currentIcon: string | null;
  readonly onSelectIcon: (icon: string | null) => void;
  readonly onOpenChange: (open: boolean) => void;
}

export function DocumentIconDialog({
  open,
  documentTitle,
  currentIcon,
  onSelectIcon,
  onOpenChange,
}: DocumentIconDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" data-slot="document-icon-dialog">
        <DialogTitle>Set icon</DialogTitle>
        <DialogDescription>Choose an icon for {documentTitle}.</DialogDescription>
        <div role="listbox" aria-label="Document icons" className="grid grid-cols-4 gap-1.5 pt-1">
          {DOCUMENT_ICON_OPTIONS.map((option) => {
            const selected = currentIcon === option.id;
            return (
              <button
                key={option.id}
                type="button"
                role="option"
                aria-selected={selected}
                data-icon-id={option.id}
                onClick={() => {
                  onSelectIcon(option.id);
                  onOpenChange(false);
                }}
                className={cn(
                  "flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-card border-0 px-2 py-2.5 text-caption outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                  selected
                    ? "bg-fill-selected font-medium text-fg ring-1 ring-accent ring-inset"
                    : "bg-fill-faint text-fg-muted hover:bg-fill-hover hover:text-fg",
                )}
              >
                <DocumentIcon icon={option.id} className="size-4.5" strokeWidth={1.5} />
                <span className="truncate">{option.label}</span>
              </button>
            );
          })}
        </div>
        {currentIcon && (
          <div className="flex justify-end pt-2">
            <Button
              type="button"
              variant="ghost"
              size="small"
              onClick={() => {
                onSelectIcon(null);
                onOpenChange(false);
              }}
            >
              Remove icon
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
