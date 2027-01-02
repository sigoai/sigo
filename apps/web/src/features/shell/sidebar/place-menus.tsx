import { spacePlace, type VersionedLayout } from "@sigo/layout/contract";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { Copy, GitBranch, ListFilter, Pencil, Plus, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
  toast,
} from "../../../ui/index.ts";
import type { EnvironmentClient } from "../../environment/environment-api.ts";
import type { PlacedSpace } from "../../environment/use-computer-places.ts";
import { copyPath } from "../../files/file-body.tsx";
import { CloseDialog } from "../../workbench/close-dialog.tsx";
import { askBeforeClosing } from "../../workbench/close-question.ts";
import { layoutFailure } from "../../workbench/layout-failure.ts";
import { useNewSpace } from "../../workbench/new-space-button.tsx";
import { RemoveWorktree } from "../../workbench/remove-worktree.tsx";
import { RenameField } from "../../workbench/rename-field.tsx";
import { useCoreLayout } from "../../workbench/use-core-layout.ts";
import { WorktreeDialog } from "../../workbench/worktree-dialog.tsx";

export function ComputerMenu({
  name,
  note,
  client,
  coreId,
  layout,
  onFilter,
  shownAlone,
  children,
}: {
  name: string;
  note: string | undefined;
  client: EnvironmentClient;
  coreId: string | undefined;
  layout: VersionedLayout | undefined;
  onFilter: (() => void) | undefined;
  shownAlone: boolean;
  children: ReactNode;
}) {
  // The menu closes before the computer publishes the new Space. The row stays mounted.
  const { create, creating } = useNewSpace(client, coreId, layout);
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent aria-label={name}>
        {layout && coreId ? (
          <ContextMenuItem disabled={creating} onSelect={create}>
            <Plus aria-hidden="true" />
            New Space
          </ContextMenuItem>
        ) : (
          <ContextMenuItem disabled>
            <Plus aria-hidden="true" />
            New Space ({note ?? "Unavailable"})
          </ContextMenuItem>
        )}
        {onFilter && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem onSelect={onFilter}>
              <ListFilter aria-hidden="true" />
              {shownAlone ? "Show all computers" : `Show only ${name}`}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );
}

export function SpaceMenu({
  client,
  space,
  core,
  watched,
  children,
}: {
  client: EnvironmentClient;
  space: PlacedSpace;
  core: TerminalDirectory["cores"][number] | undefined;
  watched: VersionedLayout | undefined;
  children: ReactNode;
}) {
  const [requested, setRequested] = useState(false);
  const { layout } = useCoreLayout(client, space.coreId, watched, requested);
  const [renaming, setRenaming] = useState(false);
  const [question, setQuestion] = useState<string>();
  const [removing, setRemoving] = useState(false);
  const [worktree, setWorktree] = useState<"new" | "open">();
  const document = watched?.value?.spaces.find(({ id }) => id === space.spaceId);
  const cwd = new Map(
    core?.terminals.flatMap(({ terminalId, cwd }) => (cwd ? [[terminalId, cwd]] : [])),
  );
  const path = document && spacePlace(document, cwd);
  const unavailable = !watched || !layout;
  const worktreeUnavailable = !watched
    ? "Offline"
    : space.machine
      ? "Not available on a Remote machine"
      : !document?.repository && !space.branch
        ? "Not a Git repository"
        : undefined;
  const close = () => {
    if (!layout || unavailable) return;
    void layout
      .closeSpace(
        space.spaceId,
        { space: space.name, terminals: {} },
        core?.terminals.filter(({ program }) => program?.agent).map(({ terminalId }) => terminalId),
      )
      .catch((error: unknown) => toast.error(layoutFailure(error)));
  };
  const ask = () => {
    void askBeforeClosing(client.connectedRpc, space.coreId, space.terminals).then((answer) =>
      answer ? setQuestion(answer) : close(),
    );
  };
  return (
    <div className="relative">
      <ContextMenu
        onOpenChange={(open) => {
          if (open) setRequested(true);
        }}
      >
        <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
        <ContextMenuContent
          aria-label={space.name}
          onCloseAutoFocus={(event) => {
            if (renaming) event.preventDefault();
          }}
        >
          <ContextMenuItem disabled={unavailable} onSelect={() => setRenaming(true)}>
            <Pencil aria-hidden="true" />
            Rename{!watched && " (Offline)"}
          </ContextMenuItem>
          {path && (
            <ContextMenuItem onSelect={() => copyPath(path)}>
              <Copy aria-hidden="true" />
              Copy path
            </ContextMenuItem>
          )}
          {!space.nested && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                disabled={unavailable || Boolean(worktreeUnavailable)}
                onSelect={() => setWorktree("new")}
              >
                <Plus aria-hidden="true" />
                New worktree…{worktreeUnavailable && ` (${worktreeUnavailable})`}
              </ContextMenuItem>
              <ContextMenuItem
                disabled={unavailable || Boolean(worktreeUnavailable)}
                onSelect={() => setWorktree("open")}
              >
                <GitBranch aria-hidden="true" />
                Open worktree…{worktreeUnavailable && ` (${worktreeUnavailable})`}
              </ContextMenuItem>
            </>
          )}
          <ContextMenuSeparator />
          <ContextMenuItem disabled={unavailable} onSelect={ask}>
            <X aria-hidden="true" />
            Close Space{!watched && " (Offline)"}
          </ContextMenuItem>
          {space.nested && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem
                disabled={unavailable || Boolean(space.machine)}
                onSelect={() => setRemoving(true)}
              >
                Remove worktree…
              </ContextMenuItem>
            </>
          )}
          {space.branch && (
            <>
              <ContextMenuSeparator />
              <ContextMenuItem disabled>{space.branch}</ContextMenuItem>
            </>
          )}
        </ContextMenuContent>
      </ContextMenu>
      {removing && layout && (
        <RemoveWorktree
          client={client}
          space={space}
          layout={layout}
          onClose={() => setRemoving(false)}
        />
      )}
      {worktree && (
        <WorktreeDialog
          client={client}
          coreId={space.coreId}
          spaceId={space.spaceId}
          spaceName={space.name}
          mode={worktree}
          onClose={() => setWorktree(undefined)}
        />
      )}
      {renaming && (
        <RenameField
          name={space.name}
          onDone={(name) => {
            setRenaming(false);
            if (name !== undefined && name.trim() !== space.name)
              void layout
                ?.rename({ spaceId: space.spaceId }, name.trim())
                .catch((error: unknown) => toast.error(layoutFailure(error)));
          }}
        />
      )}
      {question && (
        <CloseDialog
          title={`Close ${space.name}?`}
          action="Close Space"
          question={question}
          onAnswer={(yes) => {
            setQuestion(undefined);
            if (yes) close();
          }}
        />
      )}
    </div>
  );
}
