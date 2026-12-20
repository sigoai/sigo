import type { ChatView } from "@sigo/conversations/headless";
import {
  ListCollapse,
  Maximize2,
  Minimize2,
  Move,
  Pencil,
  SquareSplitHorizontal,
  SquareSplitVertical,
  Type,
  X,
} from "lucide-react";

import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
} from "../../ui/index.ts";
import { TERMINAL_FONT_SIZE } from "../settings/appearance.ts";
import { CopyTerminalIdMenuItem } from "./copy-terminal-id-menu-item.tsx";
import type { PaneMenuProps } from "./pane-menu.tsx";
import { useShortcutConfiguration } from "./shortcuts.ts";
import { commandTitle } from "./workbench-commands.ts";

// Items shared by the pane `...` dropdown and the pane context menu (SIGO-461): rendered only while a menu is open.

const PANE_FONT_SIZES = Array.from(
  { length: TERMINAL_FONT_SIZE.max - TERMINAL_FONT_SIZE.min + 1 },
  (_, index) => TERMINAL_FONT_SIZE.min + index,
);

export function PaneMenuItems({
  expanded,
  zoomDisabled,
  onToggleExpand,
  split,
  resize,
  font,
  terminalId,
  rename,
  afterClose,
  close,
  end,
  view,
}: PaneMenuProps & { afterClose: (action: () => void) => void }) {
  const { labels } = useShortcutConfiguration();
  const renameHint = labels("rename-pane")[0];
  const closeHint = labels("close-pane")[0];
  const zoomHint = labels("toggle-pane-zoom")[0];
  const splitRightHint = labels("split-right")[0];
  const splitDownHint = labels("split-down")[0];
  const increaseHint = labels("font-increase").join(" / ");
  const decreaseHint = labels("font-decrease").join(" / ");
  const resetHint = labels("font-reset").join(" / ");
  return (
    <>
      {view && (
        <>
          <DropdownMenuRadioGroup
            aria-label="View"
            value={view.current}
            onValueChange={(value) => view.onView(value === "chat" ? "chat" : "terminal")}
          >
            <DropdownMenuRadioItem value="terminal">Terminal</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="chat" disabled={!view.chatAvailable}>
              Chat
              {!view.chatAvailable && <span className="text-fg-subtle"> ({view.reason})</span>}
            </DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          {view.current === "chat" && view.chat && (
            <ChatViewMenu view={view.chat.view} onView={view.chat.onView} />
          )}
          <DropdownMenuSeparator />
        </>
      )}
      {split && (
        <>
          <DropdownMenuItem disabled={split.disabled} onSelect={() => split.onSplit("right")}>
            <SquareSplitHorizontal aria-hidden="true" />
            Split right
            {splitRightHint && (
              <DropdownMenuShortcut aria-hidden="true">{splitRightHint}</DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
          <DropdownMenuItem disabled={split.disabled} onSelect={() => split.onSplit("down")}>
            <SquareSplitVertical aria-hidden="true" />
            Split down
            {splitDownHint && (
              <DropdownMenuShortcut aria-hidden="true">{splitDownHint}</DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuItem disabled={zoomDisabled} onSelect={onToggleExpand}>
        {expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
        {expanded ? "Restore split" : "Zoom pane"}
        {zoomHint && <DropdownMenuShortcut aria-hidden="true">{zoomHint}</DropdownMenuShortcut>}
      </DropdownMenuItem>
      {resize && (
        <DropdownMenuItem disabled={resize.disabled} onSelect={resize.onStart}>
          <Move aria-hidden="true" />
          Resize pane
        </DropdownMenuItem>
      )}
      {font && (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <Type aria-hidden="true" />
            Font size
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            <DropdownMenuRadioGroup
              aria-label="Terminal font size"
              value={String(font.size ?? font.defaultSize)}
            >
              {PANE_FONT_SIZES.map((size) => (
                <DropdownMenuRadioItem
                  key={size}
                  value={String(size)}
                  onSelect={() => font.change(size)}
                >
                  {size} px
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={font.size === undefined}
              onSelect={() => font.change(undefined)}
            >
              Follow appearance ({font.defaultSize} px)
              {resetHint && (
                <DropdownMenuShortcut aria-hidden="true">{resetHint}</DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!font.canIncrease} onSelect={font.increase}>
              {commandTitle("font-increase")}
              {increaseHint && (
                <DropdownMenuShortcut aria-hidden="true">{increaseHint}</DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
            <DropdownMenuItem disabled={!font.canDecrease} onSelect={font.decrease}>
              {commandTitle("font-decrease")}
              {decreaseHint && (
                <DropdownMenuShortcut aria-hidden="true">{decreaseHint}</DropdownMenuShortcut>
              )}
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      )}
      {terminalId && (
        <>
          <DropdownMenuSeparator />
          {rename && (
            <DropdownMenuItem
              disabled={rename.disabled}
              onSelect={() => {
                afterClose(rename.onStart);
              }}
            >
              <Pencil aria-hidden="true" />
              {commandTitle("rename-pane")}
              {renameHint && <DropdownMenuShortcut>{renameHint}</DropdownMenuShortcut>}
            </DropdownMenuItem>
          )}
          <CopyTerminalIdMenuItem terminalId={terminalId} />
        </>
      )}
      {close && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={close.disabled} onSelect={close.onClose}>
            <X aria-hidden="true" />
            Close pane <span className="text-fg-subtle">(keep running)</span>
            {closeHint && <DropdownMenuShortcut>{closeHint}</DropdownMenuShortcut>}
          </DropdownMenuItem>
          {end && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" disabled={end.disabled} onSelect={end.onEnd}>
                <X aria-hidden="true" />
                End terminal
              </DropdownMenuItem>
            </>
          )}
        </>
      )}
    </>
  );
}

/** Chat view (decision 0150): Normal folds each run and hides thinking, Detailed opens everything. */
function ChatViewMenu({ view, onView }: { view: ChatView; onView: (view: ChatView) => void }) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <ListCollapse aria-hidden="true" />
        Chat view
        <span className="ml-auto pl-4 text-fg-subtle">
          {view === "detailed" ? "Detailed" : "Normal"}
        </span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <DropdownMenuRadioGroup
          aria-label="Chat view"
          value={view}
          onValueChange={(next) => onView(next === "detailed" ? "detailed" : "normal")}
        >
          <DropdownMenuRadioItem value="normal">Normal</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="detailed">Detailed</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
