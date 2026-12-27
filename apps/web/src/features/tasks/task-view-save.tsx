import { ChevronDown } from "lucide-react";
import { useState } from "react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import type { TaskViewActions } from "./task-view-actions.ts";
import type { OpenTaskView } from "./use-task-view.ts";

/** What to do with changes to a View. Until they are saved they are this person's alone. */
export function TaskViewSaveControls({
  view,
  actions,
  onSaveAs,
}: {
  readonly view: OpenTaskView;
  readonly actions: TaskViewActions | undefined;
  readonly onSaveAs: () => void;
}) {
  const { saved } = view.open;
  const [saveAsRequested, setSaveAsRequested] = useState(false);
  return (
    <div className="flex flex-none items-center gap-1.5">
      <Button type="button" size="small" variant="ghost" onClick={view.reset}>
        Reset
      </Button>
      {actions && !saved && (
        <Button type="button" size="small" onClick={onSaveAs}>
          Save as View…
        </Button>
      )}
      {actions && saved && (
        <div className="flex items-center rounded-capsule bg-fill-regular">
          <Button type="button" size="small" variant="ghost" onClick={() => actions.save(saved)}>
            Save
          </Button>
          <DropdownMenu modal={false}>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="small"
                variant="ghost"
                iconOnly
                aria-label="More ways to save"
              >
                <ChevronDown aria-hidden="true" className="size-2.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              aria-label="More ways to save"
              // The form opens once the menu is gone, so that the closing menu cannot take its focus.
              onCloseAutoFocus={(event) => {
                if (!saveAsRequested) return;
                event.preventDefault();
                setSaveAsRequested(false);
                onSaveAs();
              }}
            >
              <DropdownMenuItem onSelect={() => setSaveAsRequested(true)}>
                Save as new View…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </div>
  );
}
