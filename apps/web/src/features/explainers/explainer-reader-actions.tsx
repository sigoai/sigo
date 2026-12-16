import { Columns2, Ellipsis, FileText, LockKeyhole } from "lucide-react";
import { useRef, useState } from "react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "../../ui/index.ts";
import { ExplainerDeleteItem } from "./explainer-deletion.tsx";

export function ExplainerReaderActions({
  sourceNote,
  onDelete,
  onCompare,
}: {
  sourceNote: string;
  onDelete: (() => void) | undefined;
  onCompare: (() => void) | undefined;
}) {
  const [noteOpen, setNoteOpen] = useState(false);
  const more = useRef<HTMLButtonElement>(null);
  return (
    <Popover open={noteOpen} onOpenChange={setNoteOpen}>
      <DropdownMenu modal={false}>
        <PopoverAnchor asChild>
          <DropdownMenuTrigger asChild>
            <Button
              ref={more}
              type="button"
              size="small"
              variant="ghost"
              iconOnly
              className="size-7.5 text-fg-muted"
              aria-label="More actions"
            >
              <Ellipsis aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
        </PopoverAnchor>
        <DropdownMenuContent
          align="end"
          aria-label="Explainer actions"
          className="w-62"
          onCloseAutoFocus={(event) => {
            if (noteOpen) event.preventDefault();
          }}
        >
          {onCompare && (
            <DropdownMenuItem onSelect={onCompare}>
              <Columns2 className="size-4" aria-hidden="true" />
              Compare versions
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => setNoteOpen(true)}>
            <FileText className="size-4" aria-hidden="true" />
            Source note
          </DropdownMenuItem>
          {onDelete && <ExplainerDeleteItem onSelect={onDelete} />}
        </DropdownMenuContent>
      </DropdownMenu>
      <PopoverContent
        align="end"
        aria-label="Source note"
        className="w-100 max-w-[calc(100vw-2rem)] p-4"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          more.current?.focus();
        }}
      >
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-body-lg font-semibold">Source note</h2>
          <span className="flex items-center gap-1.5 text-body-sm text-fg-muted">
            <LockKeyhole className="size-3.25" aria-hidden="true" />
            Only you
          </span>
        </div>
        <p className="mt-2.5 mb-0 max-h-72 overflow-y-auto text-body wrap-anywhere whitespace-pre-wrap">
          {sourceNote}
        </p>
      </PopoverContent>
    </Popover>
  );
}
