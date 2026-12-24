import { getAgentAvailability } from "@sigo/layout/client";
import { AGENT_PRESETS, type AgentPreset } from "@sigo/layout/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";

import {
  AgentMark,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { environmentKey } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";

const NAMES: Record<AgentPreset, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

/** Agents that can start in a new tab. One that is not installed stays in the list, and says so. */
export function AgentMenu({
  coreId,
  disabled,
  onStart,
}: {
  coreId: string;
  disabled: boolean;
  onStart: (preset: AgentPreset) => void;
}) {
  const { client } = useEnvironmentContext();
  const [open, setOpen] = useState(false);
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
        aria-label="Start an agent"
        title="Start an agent"
        disabled={disabled}
        className={cn(iconButtonClass, "-ml-1 w-5")}
      >
        <ChevronDown aria-hidden="true" className="size-3" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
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
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
