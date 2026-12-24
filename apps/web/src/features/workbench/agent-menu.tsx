import { getAgentAvailability } from "@sigo/layout/client";
import { AGENT_PRESETS, type AgentPreset } from "@sigo/layout/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, SquareTerminal } from "lucide-react";
import { useRef, useState } from "react";

import {
  AgentMark,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { useShortcutHint } from "../keyboard/shortcuts.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";

const NAMES: Record<AgentPreset, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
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

/**
 * Agents that can start in a new tab, and Scratch. An agent that is not installed stays in the list,
 * and says so.
 */
export function AgentMenu({
  coreId,
  disabled,
  scratch,
  onStart,
}: {
  coreId: string;
  disabled: boolean;
  scratch: ScratchEntry;
  onStart: (preset: AgentPreset) => void;
}) {
  const { client } = useEnvironmentContext();
  const [open, setOpen] = useState(false);
  const scratchKey = useShortcutHint("toggle-scratch");
  const chosen = useRef(false);
  const found = useQuery({
    queryKey: queryKeys.environment(environmentKey(client.target), "agents", coreId),
    queryFn: ({ signal }) => getAgentAvailability(client.rpc, coreId, signal),
    enabled: open,
    // Someone may install one between two looks.
    staleTime: 0,
  }).data;
  const missing = (preset: AgentPreset) => found?.[preset] === "missing";
  const presets = [
    ...AGENT_PRESETS.filter((preset) => !missing(preset)),
    ...AGENT_PRESETS.filter(missing),
  ];
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger
        aria-label="Start an agent or Scratch"
        title="Start an agent or Scratch"
        disabled={disabled}
        className={cn(iconButtonClass, "-ml-1 w-5")}
      >
        <ChevronDown aria-hidden="true" className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(event) => {
          if (!chosen.current) return;
          chosen.current = false;
          event.preventDefault();
          scratch.toggle();
        }}
      >
        <DropdownMenuLabel>Start an agent</DropdownMenuLabel>
        {presets.map((preset) => (
          <DropdownMenuItem
            key={preset}
            disabled={missing(preset)}
            onSelect={() => onStart(preset)}
          >
            <AgentMark agent={preset} size="sm" className={cn(missing(preset) && "grayscale")} />
            <span className="flex-1">{NAMES[preset]}</span>
            {missing(preset) && <span className="text-label">Not installed</span>}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={scratch.unavailable !== undefined}
          title={scratch.unavailable}
          // After the menu is gone, which would take the keyboard from the sheet.
          onSelect={() => (chosen.current = true)}
        >
          <SquareTerminal aria-hidden="true" className="size-4" />
          <span className="flex-1">{scratch.open ? "Hide Scratch" : "Scratch terminal"}</span>
          {scratch.busy || scratch.unavailable ? (
            <span className="text-label">
              {scratch.busy ? "Running" : "Not on remote machines"}
            </span>
          ) : (
            scratchKey && <DropdownMenuShortcut>{scratchKey}</DropdownMenuShortcut>
          )}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
