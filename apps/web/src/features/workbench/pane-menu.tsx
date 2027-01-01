import { getWorktreeCatalog } from "@sigo/layout/client";
import { queryKeys } from "@sigo/state/react";
import type { SplitSizes } from "@sigo/terminal-engine/bindings";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Columns2,
  Copy,
  Ellipsis,
  GitBranch,
  Paperclip,
  Pencil,
  Plus,
  Rows2,
  X,
} from "lucide-react";
import { use, type ReactNode } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { computerLink } from "../environment/computer-links.ts";
import { environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { filesRailTab } from "../files/files-rail-store.ts";
import { useTerminalLoanAction } from "../lending/terminal-lend-menu.tsx";
import { TERMINAL_FONT_SIZE, useAppearance } from "../settings/appearance.ts";
import { FilesRailContext } from "../shell/right-rail-context.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import type { PanePlace, TabPlace } from "./core-layout.ts";
import { RenameField } from "./rename-field.tsx";
import { copyText } from "./terminal-copy.ts";

export interface PaneActions {
  readonly split: (place: PanePlace, direction: "right" | "down", terminal: string | null) => void;
  readonly close: (place: PanePlace) => void;
  readonly rename: (place: PanePlace, name: string) => void;
  /** Settles when the layout has the sizes, or when it does not take them. */
  readonly resize: (place: TabPlace, sizes: SplitSizes) => Promise<void>;
}

interface MenuProps {
  place: PanePlace;
  reference: TerminalReference | null;
  machine: string | undefined;
  split: "none" | "hidden" | "shown";
  busy: boolean;
  actions: PaneActions;
  fontSize: number | undefined;
  onFontSize: (size: number | undefined) => void;
  onRename: () => void;
  onWorktree: (mode: "new" | "open") => void;
  onResize: () => void;
  loan: ReturnType<typeof useTerminalLoanAction>;
  context?: boolean;
}

function PaneItems({
  place,
  reference,
  machine,
  split,
  busy,
  actions,
  fontSize,
  onFontSize,
  onRename,
  onWorktree,
  onResize,
  loan,
  context,
}: MenuProps) {
  const rail = use(FilesRailContext);
  const { client } = useEnvironmentContext();
  const navigate = useNavigate();
  const coreId = reference?.coreId;
  const { spaceId } = place;
  const { data } = useQuery({
    queryKey: queryKeys.environment(
      environmentKey(client.target),
      "worktree-catalog",
      coreId ?? "",
      spaceId,
    ),
    queryFn: ({ signal }) =>
      getWorktreeCatalog(client.connectedRpc, { coreId: coreId ?? "", spaceId }, signal),
    enabled: Boolean(coreId && !machine),
    retry: false,
  });
  const catalog = data?.kind === "repository" ? data : undefined;
  const current = catalog?.checkouts.find(({ path }) => path === catalog.source.checkout);
  const { terminalFontSize } = useAppearance();
  const size = fontSize ?? terminalFontSize;
  const terminal = reference?.terminalId ?? null;
  const id = machine && terminal ? `${machine}/${terminal}` : terminal;
  const Item = context ? ContextMenuItem : DropdownMenuItem;
  const Separator = context ? ContextMenuSeparator : DropdownMenuSeparator;
  const Sub = context ? ContextMenuSub : DropdownMenuSub;
  const Trigger = context ? ContextMenuSubTrigger : DropdownMenuSubTrigger;
  const Content = context ? ContextMenuSubContent : DropdownMenuSubContent;
  return (
    <>
      <Item onSelect={onRename}>
        <Pencil aria-hidden="true" />
        Rename
      </Item>
      {split !== "hidden" && (
        <>
          <Item
            disabled={busy || !terminal}
            onSelect={() => actions.split(place, "right", terminal)}
          >
            <Columns2 aria-hidden="true" />
            Split right
          </Item>
          <Item
            disabled={busy || !terminal}
            onSelect={() => actions.split(place, "down", terminal)}
          >
            <Rows2 aria-hidden="true" />
            Split down
          </Item>
        </>
      )}
      <Separator />
      {catalog && coreId && (
        <>
          <Sub>
            <Trigger>
              <GitBranch aria-hidden="true" />
              {current?.branch || "Worktrees"}
            </Trigger>
            <Content>
              {catalog.checkouts.map(
                ({ path, branch, space }) =>
                  space && (
                    <Item
                      key={path}
                      onSelect={() =>
                        void navigate(
                          computerLink(client.target.environmentId, {
                            core: coreId,
                            space: space.id,
                          }),
                        )
                      }
                    >
                      <GitBranch aria-hidden="true" />
                      {branch ?? space.name}
                    </Item>
                  ),
              )}
              <Separator />
              <Item onSelect={() => onWorktree("new")}>
                <Plus aria-hidden="true" />
                New worktree…
              </Item>
              <Item onSelect={() => onWorktree("open")}>
                <GitBranch aria-hidden="true" />
                Open worktree…
              </Item>
            </Content>
          </Sub>
          <Item
            disabled={!rail}
            onSelect={() => {
              filesRailTab.setState({ tab: "changes" });
              rail?.setOpen(true);
            }}
          >
            Changes
          </Item>
        </>
      )}
      <Item
        disabled={!terminal || !rail}
        onSelect={() => {
          filesRailTab.setState({ tab: "files" });
          rail?.setOpen(true);
        }}
      >
        <Paperclip aria-hidden="true" />
        Insert file…
      </Item>
      <Separator />
      <Item disabled={!id} onSelect={() => id && copyText(Promise.resolve(id))}>
        <Copy aria-hidden="true" />
        Copy terminal ID{id && ` (${id})`}
      </Item>
      <Sub>
        <Trigger>More</Trigger>
        <Content>
          <Item disabled={split !== "shown"} onSelect={onResize}>
            Resize pane
            {split === "none" ? " (No split)" : split === "hidden" ? " (Show split first)" : ""}
          </Item>
          <Separator />
          <Item disabled>Font size ({size}px)</Item>
          <Item
            disabled={!terminal || size >= TERMINAL_FONT_SIZE.max}
            onSelect={() => onFontSize(size + 1)}
          >
            Increase font size
          </Item>
          <Item
            disabled={!terminal || size <= TERMINAL_FONT_SIZE.min}
            onSelect={() => onFontSize(size - 1)}
          >
            Decrease font size
          </Item>
          <Item disabled={!terminal} onSelect={() => onFontSize(undefined)}>
            Reset font size
          </Item>
        </Content>
      </Sub>
      {loan && <Item onSelect={loan.run}>{loan.label}</Item>}
      <Separator />
      <Item onSelect={() => actions.close(place)}>
        <X aria-hidden="true" />
        Close
      </Item>
    </>
  );
}

/** The name and its button offer the same actions. Right-click on the terminal stays with it. */
export function PaneMenu({
  children,
  title,
  renaming,
  setRenaming,
  ...props
}: Omit<MenuProps, "loan" | "onRename" | "context"> & {
  children: ReactNode;
  title: string;
  renaming: boolean;
  setRenaming: (value: boolean) => void;
}) {
  const loan = useTerminalLoanAction(props.reference);
  const menu = { ...props, loan, onRename: () => setRenaming(true) };
  const returnFocus = (event: Event) => {
    if (renaming) event.preventDefault();
  };
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={returnFocus}>
        <PaneItems {...menu} context />
      </ContextMenuContent>
      {renaming && (
        <RenameField
          name={title}
          onDone={(name) => {
            setRenaming(false);
            if (name !== undefined && name.trim() !== title)
              props.actions.rename(props.place, name.trim());
          }}
        />
      )}
    </ContextMenu>
  );
}

export function PaneMenuButton(props: Omit<MenuProps, "loan" | "context">) {
  const loan = useTerminalLoanAction(props.reference);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label="Pane menu" title="Pane menu" className={iconButtonClass}>
        <Ellipsis aria-hidden="true" className="size-4" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <PaneItems {...props} loan={loan} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
