import { Ellipsis } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import { copyPath } from "./file-body.tsx";
import { useSpaceFiles } from "./space-files.ts";
import { useAfterMenu } from "./use-after-menu.ts";

/** More of what can be done with a file. */
export function FileMenu({
  path,
  relative,
  onOpenAsPane,
  onLeave,
}: {
  /** The absolute path. */
  readonly path: string;
  readonly relative: string | undefined;
  /** Given where the button of its own does not fit. */
  readonly onOpenAsPane?: (() => void) | undefined;
  /** The person goes on in the terminal. */
  readonly onLeave: () => void;
}) {
  const { insertPath } = useSpaceFiles();
  const { after, onCloseAutoFocus } = useAfterMenu();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="More" title="More" className={iconButtonClass}>
        <Ellipsis aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus}>
        {onOpenAsPane && (
          <DropdownMenuItem onSelect={after(onOpenAsPane)}>Open as pane</DropdownMenuItem>
        )}
        <DropdownMenuItem
          onSelect={after(() => {
            onLeave();
            insertPath(path);
          })}
        >
          Insert path
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => copyPath(path)}>Copy path</DropdownMenuItem>
        {relative !== undefined && (
          <DropdownMenuItem onSelect={() => copyPath(relative)}>
            Copy relative path
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
