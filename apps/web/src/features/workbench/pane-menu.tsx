import { getWorktreeCatalog } from "@sigo/layout/client";
import { queryKeys } from "@sigo/state/react";
import type { SplitSizes } from "@sigo/terminal-engine/bindings";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  Columns2,
  Copy,
  Eye,
  Check,
  ChevronDown,
  GitBranch,
  Paperclip,
  Pencil,
  Plus,
  Rows2,
  X,
} from "lucide-react";
import { use, useRef, useState, type ReactNode } from "react";

import {
  AgentMark,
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
import type { PanePlace, TabPlace } from "./core-layout.ts";
import { RenameField } from "./rename-field.tsx";
import { copyText } from "./terminal-copy.ts";
import { pickTerminalImage } from "./terminal-inserts.ts";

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
  tucked: readonly { id: string; title: string }[];
  onShow: (id: string) => void;
  busy: boolean;
  actions: PaneActions;
  fontSize: number | undefined;
  onFontSize: (size: number | undefined) => void;
  onRename: () => void;
  onImage: () => void;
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
  tucked,
  onShow,
  busy,
  actions,
  fontSize,
  onFontSize,
  onRename,
  onImage,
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
      {tucked.map(({ id, title }) => (
        <Item key={id} onSelect={() => onShow(id)}>
          <Eye aria-hidden="true" />
          Show {title}
        </Item>
      ))}
      {tucked.length > 0 && <Separator />}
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
                      {path === catalog.source.checkout && (
                        <Check className="ms-auto" aria-label="Current worktree" />
                      )}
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
              <Separator />
              <Item disabled>{catalog.source.checkout}</Item>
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
      <Item disabled={!reference} onSelect={onImage}>
        <Paperclip aria-hidden="true" />
        Insert image…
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
  agent,
  focused,
  onFocus,
  renaming,
  setRenaming,
  ...props
}: Omit<MenuProps, "loan" | "onRename" | "onImage" | "context"> & {
  children: ReactNode;
  title: string;
  agent: string | undefined;
  focused: boolean;
  onFocus: () => void;
  renaming: boolean;
  setRenaming: (value: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const focusedAtPress = useRef(false);
  const loan = useTerminalLoanAction(props.reference);
  const transferFocus = useRef(false);
  const chosenPane = useRef<string>(undefined);
  const menu = {
    ...props,
    loan,
    onRename: () => setRenaming(true),
    onShow: (id: string) => {
      chosenPane.current = id;
    },
    onImage: () => {
      if (props.reference) transferFocus.current = pickTerminalImage(props.reference);
    },
  };
  const returnFocus = (event: Event) => {
    if (renaming || transferFocus.current || chosenPane.current) event.preventDefault();
    transferFocus.current = false;
    if (chosenPane.current) {
      const id = chosenPane.current;
      chosenPane.current = undefined;
      props.onShow(id);
    }
  };
  return (
    <div className="relative min-w-0">
      <h1 aria-label={title} className="m-0 min-w-0 text-body">
        <ContextMenu>
          <DropdownMenu open={open} onOpenChange={setOpen}>
            <ContextMenuTrigger asChild>
              <DropdownMenuTrigger
                // Wait until release so a drag from the title can move the pane.
                onPointerDown={(event) => {
                  event.preventDefault();
                  // The drag handler can focus the pane on release before the click arrives.
                  focusedAtPress.current = focused;
                }}
                onClick={(event) => {
                  if (event.detail ? focusedAtPress.current : focused) setOpen(!open);
                  else onFocus();
                }}
                aria-label="Pane menu"
                title={title}
                className="flex h-7.5 max-w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-body text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus data-[state=open]:bg-fill-selected"
              >
                <AgentMark agent={agent} fallback="shell" aria-hidden="true" />
                {children}
                <ChevronDown className="size-3 flex-none text-fg-subtle" aria-hidden="true" />
              </DropdownMenuTrigger>
            </ContextMenuTrigger>
            <DropdownMenuContent align="start" onCloseAutoFocus={returnFocus}>
              <PaneItems {...menu} />
            </DropdownMenuContent>
          </DropdownMenu>
          <ContextMenuContent onCloseAutoFocus={returnFocus}>
            <PaneItems {...menu} context />
          </ContextMenuContent>
        </ContextMenu>
      </h1>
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
    </div>
  );
}
