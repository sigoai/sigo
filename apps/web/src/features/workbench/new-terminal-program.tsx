import { Input, Label } from "../../ui/index.ts";
import { RUN_PRESETS, type RunPresetId } from "./new-terminal.ts";

// Program section of the New terminal dialog: preset buttons above a free-form command input.

export function NewTerminalProgram({
  commandId,
  command,
  checked,
  lastRun,
  onCommand,
}: {
  commandId: string;
  command: string;
  /** Preset id matching the current command text, if any. */
  checked: RunPresetId | undefined;
  lastRun: RunPresetId | undefined;
  onCommand: (command: string) => void;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-label font-medium text-fg-muted">Program</span>
      <div role="radiogroup" aria-label="Program" className="grid grid-cols-4 gap-1.5">
        {RUN_PRESETS.map((preset) => {
          const sub =
            preset.id === "shell" ? "Login shell" : preset.id === lastRun ? "Last used" : "";
          return (
            <button
              key={preset.id}
              type="button"
              role="radio"
              aria-checked={checked === preset.id}
              onClick={() => onCommand(preset.command)}
              className="flex h-13 min-w-0 cursor-pointer flex-col items-start justify-center gap-0.5 rounded-card border-0 bg-fill-regular px-3 text-left text-fg transition-colors hover:bg-fill-strong focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none aria-checked:bg-fill-selected aria-checked:ring-2 aria-checked:ring-accent"
            >
              <span className="max-w-full truncate font-medium">{preset.label}</span>
              {sub && <span className="text-caption text-fg-subtle">{sub}</span>}
            </button>
          );
        })}
      </div>
      <Label htmlFor={commandId} className="sr-only">
        Command
      </Label>
      <Input
        id={commandId}
        value={command}
        placeholder="Start a login shell, or enter a command to run"
        maxLength={1000}
        spellCheck={false}
        autoComplete="off"
        className="h-8.5 border-0 px-3.5 font-mono text-label focus-within:ring-2 focus-within:ring-line-focus"
        onChange={(event) => onCommand(event.currentTarget.value)}
      />
    </div>
  );
}
