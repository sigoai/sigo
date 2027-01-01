import { getAgentAvailability } from "@sigo/layout/client";
import { AGENT_PRESETS, type AgentPreset, type TerminalLaunch } from "@sigo/layout/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";
import { GitBranch, Plus, Square, SquareTerminal } from "lucide-react";
import { useRef, useState } from "react";

import {
  AgentMark,
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { EmptyPage } from "../../ui/patterns/empty-page.tsx";
import { environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { useShortcutHint } from "../keyboard/shortcuts.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import { NewTerminal } from "./new-terminal.tsx";
import { WorktreeDialog } from "./worktree-dialog.tsx";

export const NAMES: Record<AgentPreset, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
};

/** The way to Scratch for the pointer, and what runs in it. */
export interface ScratchEntry {
  readonly open: boolean;
  readonly toggle: () => void;
  /** Why it cannot open here. */
  readonly unavailable: string | undefined;
  /** Something runs in it, also while it is hidden. */
  readonly busy: boolean;
}

function useInstalledAgents(coreId: string, enabled: boolean) {
  const { client } = useEnvironmentContext();
  return useQuery({
    queryKey: queryKeys.environment(environmentKey(client.target), "agents", coreId),
    queryFn: ({ signal }) => getAgentAvailability(client.rpc, coreId, signal),
    enabled,
    staleTime: 0,
  }).data;
}

export function EmptySpace({
  coreId,
  spaceName,
  onStart,
  disabled,
}: {
  coreId: string;
  spaceName: string;
  onStart: (preset: AgentPreset | "shell") => void;
  disabled: boolean;
}) {
  const found = useInstalledAgents(coreId, true);
  return (
    <EmptyPage
      art="terminal"
      title={`What's next in ${spaceName}?`}
      detail="Start an agent, or open a terminal."
      className="ring-hairline rounded-card bg-surface-pane pb-18 ring-line"
    >
      {AGENT_PRESETS.filter((preset) => found?.[preset] === "available").map((preset) => (
        <Button
          variant="secondary"
          key={preset}
          disabled={disabled}
          onClick={() => onStart(preset)}
        >
          <AgentMark agent={preset} size="sm" />
          {NAMES[preset]}
        </Button>
      ))}
      <Button variant="secondary" disabled={disabled} onClick={() => onStart("shell")}>
        <SquareTerminal aria-hidden="true" />
        Terminal
      </Button>
    </EmptyPage>
  );
}

/**
 * Agents that can start in a new tab, and Scratch. An agent that is not installed stays in the list,
 * and says so.
 */
export function AgentMenu({
  coreId,
  spaceId,
  spaceName,
  disabled,
  scratch,
  onStart,
}: {
  coreId: string;
  spaceId: string;
  spaceName: string;
  disabled: boolean;
  scratch: ScratchEntry;
  onStart: (preset: AgentPreset | "shell" | TerminalLaunch, name?: string) => void;
}) {
  const { client } = useEnvironmentContext();
  const [dialog, setDialog] = useState<"terminal" | "new" | "open">();
  const [open, setOpen] = useState(false);
  const scratchKey = useShortcutHint("toggle-scratch");
  const chosen = useRef(false);
  const found = useInstalledAgents(coreId, open);
  const missing = (preset: AgentPreset) => found?.[preset] === "missing";
  const presets = [
    ...AGENT_PRESETS.filter((preset) => !missing(preset)),
    ...AGENT_PRESETS.filter(missing),
  ];
  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger
          aria-label={`New in ${spaceName}`}
          title={`New in ${spaceName}`}
          disabled={disabled}
          className={iconButtonClass}
        >
          <Plus aria-hidden="true" className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="start"
          onCloseAutoFocus={(event) => {
            if (dialog) event.preventDefault();
            if (!chosen.current) return;
            chosen.current = false;
            event.preventDefault();
            scratch.toggle();
          }}
        >
          <DropdownMenuItem onSelect={() => onStart("shell")}>
            <SquareTerminal aria-hidden="true" />
            Terminal
          </DropdownMenuItem>
          <DropdownMenuLabel>Start an agent</DropdownMenuLabel>
          {!found && <DropdownMenuItem disabled>Checking installed agents…</DropdownMenuItem>}
          {found &&
            presets.map((preset) => (
              <DropdownMenuItem
                key={preset}
                disabled={missing(preset)}
                onSelect={() => onStart(preset)}
              >
                <AgentMark
                  agent={preset}
                  aria-hidden="true"
                  size="sm"
                  className={cn(missing(preset) && "grayscale")}
                />
                <span className="flex-1">{NAMES[preset]}</span>
                {missing(preset) && <span className="text-label">Not installed</span>}
              </DropdownMenuItem>
            ))}
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setDialog("terminal")}>
            <Square aria-hidden="true" />
            New terminal…
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!scratch.open && scratch.unavailable !== undefined}
            title={scratch.unavailable}
            // After the menu is gone, which would take the keyboard from the sheet.
            onSelect={() => (chosen.current = true)}
          >
            <SquareTerminal aria-hidden="true" className="size-4" />
            <span className="flex-1">
              {scratch.open ? "Hide scratch terminal" : "New scratch terminal"}
            </span>
            {scratch.busy || scratch.unavailable ? (
              <span className="text-label">{scratch.unavailable ?? "Running"}</span>
            ) : (
              scratchKey && <DropdownMenuShortcut>{scratchKey}</DropdownMenuShortcut>
            )}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setDialog("new")}>
            <Plus aria-hidden="true" />
            New worktree…
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setDialog("open")}>
            <GitBranch aria-hidden="true" />
            Open worktree…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === "terminal" && (
        <NewTerminal
          found={found}
          spaceName={spaceName}
          onStart={onStart}
          onClose={() => setDialog(undefined)}
        />
      )}
      {dialog && dialog !== "terminal" && (
        <WorktreeDialog
          client={client}
          coreId={coreId}
          spaceId={spaceId}
          spaceName={spaceName}
          mode={dialog}
          onClose={() => setDialog(undefined)}
        />
      )}
    </>
  );
}
