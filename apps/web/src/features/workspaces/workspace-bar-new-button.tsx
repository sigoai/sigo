import { Plus } from "lucide-react";
import type { ComponentProps } from "react";

import { useListFolded } from "../shell/list-folded.ts";

/**
 * The button at the end of the Workspace bar. While the list beside the page is folded, and in a narrow bar, it only says
 * `New`: the name of the page already says what is new (DeskWorkspaceBar, `narrow`). The bar is measured in rem, so larger
 * text shortens the button sooner.
 */
export function WorkspaceBarNewButton({
  noun,
  ...props
}: { readonly noun: "Task" | "Project" | "Document" } & Omit<
  ComponentProps<"button">,
  "type" | "className" | "children"
>) {
  const folded = useListFolded();
  return (
    <button
      type="button"
      aria-label={`New ${noun}`}
      {...props}
      className="inline-flex h-7.5 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-primary pr-3.5 pl-3 text-body font-semibold text-fg-on-primary outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <Plus aria-hidden="true" className="size-3" strokeWidth={2} />
      <span>
        New
        {!folded && <span className="@max-[40rem]/workspace-bar:hidden"> {noun}</span>}
      </span>
    </button>
  );
}
