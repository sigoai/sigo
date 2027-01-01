import { useFilesTreeState } from "@sigo/files/headless";
import { useStore } from "@sigo/state/react";
import { File, GitBranch } from "lucide-react";
import { use } from "react";

import { cn } from "../../ui/index.ts";
import { FilesRailContext } from "../shell/right-rail-context.ts";
import { filesRailTab } from "./files-rail-store.ts";
import { useSpaceFiles } from "./space-files.ts";

const views = [
  { tab: "files", label: "Files", icon: File },
  { tab: "changes", label: "Changes", icon: GitBranch },
] as const;

/** The two views of the card beside the panes. Pressing the open view puts it away. */
export function FilesButtons({ spaceName }: { spaceName: string }) {
  const rail = use(FilesRailContext);
  const { tree } = useSpaceFiles();
  const current = useStore(filesRailTab, ({ tab }) => tab);
  const count = useFilesTreeState(tree, ({ changes }) => changes?.summary.fileCount ?? 0);
  if (!rail) return null;
  return (
    <div role="group" aria-label="Beside the panes" className="flex flex-none items-center gap-0.5">
      {views.map(({ tab, label, icon: Icon }) => {
        const pressed = rail.open && tab === current;
        return (
          <button
            key={tab}
            ref={tab === current ? rail.toggleButtonRef : undefined}
            type="button"
            aria-label={label}
            title={`${label} of ${spaceName}`}
            aria-pressed={pressed}
            className={cn(
              "flex h-7 cursor-pointer items-center gap-1.5 rounded-row border-0 bg-transparent text-label font-medium text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus aria-pressed:bg-fill-selected aria-pressed:text-fg",
              rail.overlay ? "px-1.75" : "px-2.25",
            )}
            onClick={() => {
              filesRailTab.setState({ tab });
              rail.setOpen(!pressed);
            }}
          >
            <Icon aria-hidden="true" className="size-3.5" />
            {!rail.overlay && <span>{label}</span>}
            {tab === "changes" && rail.open && count > 0 && (
              <span className="font-normal text-fg-subtle tabular-nums">{count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
