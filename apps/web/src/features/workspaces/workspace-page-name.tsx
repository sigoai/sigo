import { ChevronDown, Lock } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { useListFolded } from "../shell/list-folded.ts";
import type { WorkspacePage } from "./workspace-pages.ts";

/** Beside the title of a Workspace that nobody else is in (decision 0076). */
export function OnlyYouMark() {
  return (
    <span className="inline-flex flex-none items-center gap-1 px-1.5 text-label text-fg-subtle">
      <Lock aria-hidden="true" className="size-3" />
      Only you
    </span>
  );
}

/**
 * The end of `Payments / Tasks` in the title row (DeskWorkspaceBar, decision 0227). The list beside the page has the
 * pages, so this only says which one it is. While that list is folded, the name opens them.
 */
export function WorkspacePageName({
  workspaceName,
  page,
  pages,
  titled = false,
  onOpenPage,
}: {
  readonly workspaceName: string;
  readonly page: WorkspacePage;
  readonly pages: readonly WorkspacePage[];
  /** Something of the page is open, and its own name is the heading. */
  readonly titled?: boolean | undefined;
  readonly onOpenPage: (page: WorkspacePage) => void;
}) {
  const folded = useListFolded();
  const Name = titled ? "span" : "h1";
  return (
    <>
      <span aria-hidden="true" className="mr-0.5 -ml-1 text-body-lg text-fg-subtle">
        /
      </span>
      {folded ? (
        <DropdownMenu>
          <DropdownMenuTrigger
            aria-label={`${page}, other pages of ${workspaceName}`}
            className="inline-flex h-7 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-transparent px-2 text-body-lg font-semibold text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected"
          >
            {page}
            <ChevronDown aria-hidden="true" className="size-2.5 flex-none text-fg-subtle" />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            aria-labelledby={undefined}
            aria-label={`${workspaceName} pages`}
          >
            <DropdownMenuRadioGroup
              value={page}
              onValueChange={(value) => {
                const chosen = pages.find((each) => each === value);
                if (chosen) onOpenPage(chosen);
              }}
            >
              {pages.map((each) => (
                <DropdownMenuRadioItem key={each} value={each}>
                  {each}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : (
        <Name className="m-0 flex-none text-body-lg font-semibold text-fg">{page}</Name>
      )}
    </>
  );
}
