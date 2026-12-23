import { type DesktopMenuEntry, menuLabel, resolveAgentMark } from "../../ui/index.ts";
import { MAX_PANE_FONT_SIZE_PX, MIN_PANE_FONT_SIZE_PX } from "./pane-chrome-model.ts";
import type { PaneSpace } from "./pane-space.ts";

export interface PaneMenuActions {
  readonly goToTerminal: (terminalId: string) => void;
  readonly rename: () => void;
  readonly split: (direction: "right" | "down") => void;
  readonly openWorktree: (spaceId: string) => void;
  readonly pickWorktree: (mode: "new" | "open") => void;
  readonly showChanges: () => void;
  readonly copyTerminalId: () => void;
  readonly stepFontSize: (direction: -1 | 0 | 1) => void;
  readonly close: () => void;
  readonly end: () => void;
}

export interface PaneMenuContext {
  readonly space: PaneSpace;
  readonly terminalId: string;
  readonly copyableTerminalId: string;
  readonly fontSizePx: number;
  /** Changed lines of the Space, when Files has read them. */
  readonly changes: { readonly added: number; readonly removed: number } | null;
}

/** `⌘1` to `⌘8` are places in the list and `⌘9` is its end. */
function placeShortcut(index: number, count: number): { readonly shortcut?: string } {
  if (index < 8) return { shortcut: `mod+${index + 1}` };
  return index === count - 1 ? { shortcut: "mod+9" } : {};
}

function branchEntry(
  { branch, worktrees, folder, computerOnline }: PaneSpace,
  actions: PaneMenuActions,
): DesktopMenuEntry {
  if (worktrees.length === 0) return null;
  const pick = (mode: "new" | "open") =>
    computerOnline ? { onSelect: () => actions.pickWorktree(mode) } : { disabled: true };
  const reason = computerOnline ? null : "Offline";
  return {
    id: "branch",
    label: branch || "Worktrees",
    icon: "git-branch",
    submenu: [
      ...worktrees.map(({ spaceId, label, current }) => ({
        id: `worktree-${spaceId}`,
        label,
        checked: current,
        onSelect: () => actions.openWorktree(spaceId),
      })),
      { type: "separator" },
      {
        id: "new-worktree",
        label: menuLabel("New worktree…", reason),
        icon: "plus",
        ...pick("new"),
      },
      {
        id: "open-worktree",
        label: menuLabel("Open worktree…", reason),
        icon: "folder-open",
        ...pick("open"),
      },
      ...(folder
        ? ([{ type: "separator" }, { id: "footer", label: folder, disabled: true }] as const)
        : []),
    ],
  };
}

/**
 * The menu of the name in a title row (`PaneCard.dc.html`, decision 0168). The agents and
 * terminals of the Space come first, so it does what tabs did, then what this pane can do.
 */
export function buildPaneTitleMenu(
  ctx: PaneMenuContext,
  actions: PaneMenuActions,
): readonly DesktopMenuEntry[] {
  const { terminals } = ctx.space;
  const noTerminal = ctx.terminalId.length === 0;
  const { changes } = ctx;
  return [
    ...terminals.map((terminal, index) => ({
      id: `go-${terminal.terminalId}`,
      label: terminal.title,
      icon: resolveAgentMark(
        terminal.isAgent ? terminal.programKey : null,
        terminal.isAgent ? "agent" : "shell",
      ).asset,
      checked: terminal.terminalId === ctx.terminalId,
      ...placeShortcut(index, terminals.length),
      onSelect: () => actions.goToTerminal(terminal.terminalId),
    })),
    terminals.length > 0 ? { type: "separator" } : null,
    { id: "rename-pane", label: "Rename", icon: "pencil", onSelect: actions.rename },
    {
      id: "split-right",
      label: "Split right",
      icon: "columns-2",
      shortcut: "mod+d",
      disabled: noTerminal,
      onSelect: () => actions.split("right"),
    },
    {
      id: "split-down",
      label: "Split down",
      icon: "rows-2",
      shortcut: "mod+shift+d",
      disabled: noTerminal,
      onSelect: () => actions.split("down"),
    },
    { type: "separator" },
    branchEntry(ctx.space, actions),
    ctx.space.worktrees.length > 0
      ? {
          id: "changes",
          label: changes ? `Changes  +${changes.added} −${changes.removed}` : "Changes",
          icon: "file-code",
          onSelect: actions.showChanges,
        }
      : null,
    ctx.space.worktrees.length > 0 ? { type: "separator" } : null,
    {
      id: "copy-terminal-id",
      // The name is for people, the ID is for agents (decision 0144).
      label: ctx.copyableTerminalId
        ? `Copy terminal ID (${ctx.copyableTerminalId})`
        : "Copy terminal ID",
      icon: "copy",
      shortcut: "mod+.",
      onSelect: actions.copyTerminalId,
    },
    {
      id: "font-size",
      label: `Font size (${ctx.fontSizePx}px)`,
      icon: "sliders-horizontal",
      submenu: [
        {
          id: "font-increase",
          label: "Increase font size",
          icon: "zoom-in",
          shortcut: "mod+=",
          disabled: ctx.fontSizePx >= MAX_PANE_FONT_SIZE_PX,
          onSelect: () => actions.stepFontSize(1),
        },
        {
          id: "font-decrease",
          label: "Decrease font size",
          icon: "zoom-out",
          shortcut: "mod+-",
          disabled: ctx.fontSizePx <= MIN_PANE_FONT_SIZE_PX,
          onSelect: () => actions.stepFontSize(-1),
        },
        { type: "separator" },
        {
          id: "font-reset",
          label: "Reset font size",
          shortcut: "mod+0",
          onSelect: () => actions.stepFontSize(0),
        },
      ],
    },
    { type: "separator" },
    {
      id: "close-pane",
      label: "Close and keep running",
      icon: "x",
      shortcut: "mod+w",
      onSelect: actions.close,
    },
    {
      id: "end-terminal",
      label: "End terminal",
      icon: "trash-2",
      destructive: true,
      onSelect: actions.end,
    },
  ];
}
