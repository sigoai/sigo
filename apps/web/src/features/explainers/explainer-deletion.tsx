import { EXPLAINER_RETENTION_MS, type ExplainerSummary } from "@sigo/explainers/contract";
import { ChevronLeft, Ellipsis, Trash2 } from "lucide-react";

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";

export function ExplainerDeleteDialog({
  target,
  pending,
  onClose,
  onDelete,
}: {
  target: ExplainerSummary | undefined;
  pending: boolean;
  onClose: () => void;
  onDelete: (target: ExplainerSummary) => void;
}) {
  return (
    <AlertDialog
      open={target !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <AlertDialogContent className="gap-3.5 bg-surface-card sm:max-w-100">
        <AlertDialogHeader className="gap-2.5">
          <AlertDialogTitle>Delete this Explainer?</AlertDialogTitle>
          <AlertDialogDescription>You can restore the page for 30 days.</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button
            type="button"
            size="small"
            variant="destructive"
            loading={pending}
            onClick={() => {
              if (target) onDelete(target);
            }}
          >
            Delete
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function ExplainerListMenu({ onRecentlyDeleted }: { onRecentlyDeleted: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="small"
          iconOnly
          aria-label="More Explainer list actions"
        >
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={onRecentlyDeleted}>Recently deleted</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ExplainerCardMenu({ title, onDelete }: { title: string; onDelete: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="small"
          iconOnly
          className="absolute end-2 top-2 bg-surface-popover shadow-rest"
          aria-label={`Actions for ${title}`}
        >
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <ExplainerDeleteItem onSelect={onDelete} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function ExplainerDeleteItem({ onSelect }: { onSelect: () => void }) {
  return (
    <DropdownMenuItem variant="destructive" onSelect={onSelect}>
      <Trash2 className="size-4" aria-hidden="true" />
      Delete…
    </DropdownMenuItem>
  );
}

export function explainerShortDate(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export function RecentlyDeletedExplainers({
  items,
  now,
  pending,
  onRestore,
  onBack,
}: {
  items: readonly ExplainerSummary[];
  now: number;
  pending: boolean;
  onRestore: (item: ExplainerSummary) => void;
  onBack: () => void;
}) {
  return (
    <>
      <header className="-ms-2 mb-3 flex items-center gap-2">
        <Button
          type="button"
          size="small"
          variant="ghost"
          iconOnly
          aria-label="Back to Explainers"
          onClick={onBack}
        >
          <ChevronLeft aria-hidden="true" />
        </Button>
        <h2 className="m-0 text-body-xl font-semibold">Recently deleted</h2>
      </header>
      {items.length ? (
        <ul aria-label="Recently deleted" className="m-0 list-none p-0">
          {items.map((item) => {
            const deletedAt = item.deletedAt;
            if (deletedAt == null) return null;
            const days = Math.min(
              30,
              Math.ceil((deletedAt + EXPLAINER_RETENTION_MS - now) / (24 * 60 * 60 * 1000)),
            );
            return (
              <li key={item.id} className="flex min-h-15 items-center gap-4 rounded-row">
                <span
                  aria-hidden="true"
                  className="flex h-11.5 w-19 shrink-0 items-end overflow-hidden rounded-inner bg-surface-ground p-1.5 text-body-sm font-semibold ring-1 ring-line"
                >
                  <span className="truncate">{item.title}</span>
                </span>
                <span className="min-w-0 flex-1 truncate text-body-lg font-medium">
                  {item.title}
                </span>
                <span className="text-body-sm whitespace-nowrap text-fg-muted">
                  {days} {days === 1 ? "day" : "days"} left
                </span>
                <time
                  className="text-body-sm whitespace-nowrap text-fg-muted"
                  dateTime={new Date(deletedAt).toISOString()}
                >
                  {new Date(deletedAt).toDateString() === new Date(now).toDateString()
                    ? "Deleted today"
                    : explainerShortDate(deletedAt)}
                </time>
                <Button
                  type="button"
                  size="small"
                  disabled={pending}
                  aria-label={`Restore ${item.title}`}
                  onClick={() => onRestore(item)}
                >
                  Restore
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-body text-fg-muted">No recently deleted Explainers.</p>
      )}
      <p className="mt-3 mb-0 text-body-sm text-fg-muted">
        Deleted pages can be restored for 30 days.
      </p>
    </>
  );
}

export function ExplainerUndoNotice({
  item,
  pending,
  onUndo,
}: {
  item: ExplainerSummary;
  pending: boolean;
  onUndo: () => void;
}) {
  return (
    <div className="pointer-events-auto absolute bottom-6 left-1/2 z-(--z-overlay) flex max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-3 rounded-capsule bg-surface-popover py-2 pr-2 pl-4 text-body text-fg-on-popover shadow-overlay ring-1 ring-line-overlay">
      <span role="status" className="truncate">
        Deleted “{item.title}”
      </span>
      <Button type="button" size="small" disabled={pending} onClick={onUndo}>
        Undo
      </Button>
    </div>
  );
}
