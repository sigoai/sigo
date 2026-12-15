import { Copy } from "lucide-react";

import { DropdownMenuItem, DropdownMenuShortcut } from "../../ui/index.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { copyTerminalId } from "./copy-terminal-id-command.ts";
import { useShortcutHint } from "./shortcuts.ts";
import { commandTitle } from "./workbench-commands.ts";

const COMMAND_ID = "copy-terminal-id";

export function CopyTerminalIdMenuItem({ terminalId }: { terminalId: string }) {
  const desktop = useDesktopBridge();
  const hint = useShortcutHint(COMMAND_ID);
  const slash = terminalId.lastIndexOf("/");
  return (
    <DropdownMenuItem
      textValue={commandTitle(COMMAND_ID)}
      onSelect={() => void copyTerminalId(terminalId, desktop)}
    >
      <Copy aria-hidden="true" />
      <span className="shrink-0 whitespace-nowrap">{commandTitle(COMMAND_ID)}</span>
      <span
        className="ml-auto flex max-w-36 min-w-0 justify-end font-mono text-caption text-fg-muted"
        title={terminalId}
      >
        {slash >= 0 && <span className="min-w-0 truncate">{terminalId.slice(0, slash)}</span>}
        <span className="shrink-0">{terminalId.slice(Math.max(slash, 0))}</span>
      </span>
      {hint && (
        <DropdownMenuShortcut aria-hidden="true" className="ml-0 shrink-0 whitespace-nowrap">
          {hint}
        </DropdownMenuShortcut>
      )}
    </DropdownMenuItem>
  );
}
