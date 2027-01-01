import {
  AGENT_PRESETS,
  MAX_LAYOUT_NAME_LENGTH,
  MAX_TERMINAL_COMMAND_LENGTH,
  type AgentAvailability,
  type AgentPreset,
  type TerminalLaunch,
} from "@sigo/layout/contract";
import { useState } from "react";

import {
  AgentMark,
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Input,
} from "../../ui/index.ts";
export const NAMES: Record<AgentPreset, string> = {
  claude: "Claude Code",
  codex: "Codex",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
};

export function NewTerminal({
  found,
  spaceName,
  onStart,
  onClose,
}: {
  found: AgentAvailability | undefined;
  spaceName: string;
  onStart: (preset: AgentPreset | "shell" | TerminalLaunch, name?: string) => void;
  onClose: () => void;
}) {
  const [agent, setAgent] = useState<AgentPreset | "shell">(
    AGENT_PRESETS.find((preset) => found?.[preset] === "available") ?? "shell",
  );
  const [options, setOptions] = useState(false);
  const [name, setName] = useState("");
  const [command, setCommand] = useState("");
  return (
    <Dialog open onOpenChange={onClose}>
      <DialogContent>
        <DialogTitle>New terminal</DialogTitle>
        <DialogDescription>In {spaceName}</DialogDescription>
        <div className="grid grid-cols-3 gap-2">
          {[...AGENT_PRESETS, "shell" as const].map((preset) => (
            <Button
              key={preset}
              variant="secondary"
              aria-pressed={agent === preset}
              disabled={preset !== "shell" && found?.[preset] === "missing"}
              onClick={() => setAgent(preset)}
            >
              <AgentMark agent={preset} fallback="shell" size="sm" aria-hidden="true" />
              {preset === "shell" ? "No agent" : NAMES[preset]}
            </Button>
          ))}
        </div>
        <Button variant="ghost" aria-expanded={options} onClick={() => setOptions(!options)}>
          Options
        </Button>
        {options && (
          <>
            <Input
              label="Name"
              value={name}
              maxLength={MAX_LAYOUT_NAME_LENGTH}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <Input
              label="Command"
              value={command}
              maxLength={MAX_TERMINAL_COMMAND_LENGTH}
              onChange={(event) => setCommand(event.currentTarget.value)}
            />
          </>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              onStart(
                command.trim() ? { kind: "command", command: command.trim() } : agent,
                name.trim(),
              );
              onClose();
            }}
          >
            Start {agent === "shell" ? "terminal" : NAMES[agent]}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
