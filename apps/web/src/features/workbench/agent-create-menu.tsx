import {
  AGENT_AVAILABILITY_PATH,
  AGENT_PRESETS,
  agentAvailabilitySchema,
  type AgentPreset,
} from "@sigo/layout/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";
import { useId, useLayoutEffect, useRef } from "react";

import {
  AgentMark,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuShortcut,
} from "../../ui/index.ts";
import {
  environmentKey,
  workbenchProof,
  type EnvironmentClient,
} from "../environment/environment-api.ts";

const names: Record<AgentPreset, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
};

export interface AgentCreateMenuTarget {
  client: EnvironmentClient | undefined;
  coreId: string;
  launch: (preset: AgentPreset) => void;
}

export function AgentCreateMenu({
  target: { client, coreId, launch },
  select,
}: {
  target: AgentCreateMenuTarget;
  select: (action: () => void) => void;
}) {
  const label = useId();
  const group = useRef<HTMLDivElement>(null);
  const lastFocused = useRef<HTMLDivElement>(null);
  const query = useQuery({
    queryKey: queryKeys.environment(
      client ? environmentKey(client.target) : "",
      "agent-availability",
      coreId,
    ),
    enabled: Boolean(client),
    // Each opening asks again: Host daemon answers this computer from stored discovery (refreshing it in the
    // background) and a remote machine from its last answer when the probe is slow.
    staleTime: 0,
    networkMode: "always",
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (!client) throw new Error("Missing computer.");
      // Discovery checks each agent's version and sign-in, which takes longer than finding it.
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(12_000)]);
      const { proof, lease } = await workbenchProof(client, "layout-edit", deadline);
      const reply = await lease.api
        .post(AGENT_AVAILABILITY_PATH, {
          json: { ...proof, coreId },
          signal: deadline,
        })
        .json();
      return agentAvailabilitySchema.parse(reply);
    },
  });
  // The last known answer stays on screen while a new one loads or when it fails.
  const availability = query.data;
  const checking = query.isFetching && availability === undefined;
  const presets = AGENT_PRESETS.toSorted(
    (left, right) =>
      Number(availability?.[right] === "available") - Number(availability?.[left] === "available"),
  );

  useLayoutEffect(() => {
    // Moving an existing row to its new order can blur it. Keep the same action focused.
    const item = lastFocused.current;
    if (document.activeElement === document.body && item && group.current?.contains(item))
      item.focus({ preventScroll: true });
  }, [availability]);

  return (
    <DropdownMenuGroup ref={group} aria-labelledby={label}>
      <DropdownMenuLabel id={label}>Start an agent</DropdownMenuLabel>
      {presets.map((preset) => {
        const status = availability?.[preset];
        const missing = status === "missing";
        const detail = checking
          ? "Checking…"
          : missing
            ? "Not installed"
            : status === undefined
              ? "Unable to check"
              : undefined;
        return (
          <DropdownMenuItem
            key={preset}
            aria-disabled={missing || undefined}
            className={missing ? "cursor-default opacity-50" : undefined}
            textValue={names[preset]}
            onFocus={(event) => {
              lastFocused.current = event.currentTarget;
            }}
            onSelect={(event) => {
              if (missing) event.preventDefault();
              else select(() => launch(preset));
            }}
          >
            <AgentMark agent={preset} className="size-5" aria-hidden="true" />
            {names[preset]}
            {detail && <DropdownMenuShortcut>{detail}</DropdownMenuShortcut>}
          </DropdownMenuItem>
        );
      })}
    </DropdownMenuGroup>
  );
}
