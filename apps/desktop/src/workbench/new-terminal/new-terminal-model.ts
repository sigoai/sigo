import type { AgentAvailabilityVm, LayoutShellSnapshot, SidebarSpacesSliceVm } from "sigo-native";

import { spaceIntent, type SpaceRef } from "../../shell/space-ref.ts";

export type NewTerminalProgramKey = "claude" | "codex" | "opencode" | "shell";
export type NewTerminalPlacement = "newTab" | "splitRight" | "splitBelow";

export interface NewTerminalProgramOption {
  readonly key: NewTerminalProgramKey;
  readonly label: string;
  readonly defaultCommand: string;
  readonly subLabel: string;
  readonly available: boolean;
}

export interface NewTerminalWhereOption {
  readonly spaceId: string;
  /** Where the Space is, or `null` when only the layout in front is known. */
  readonly space: SpaceRef | null;
  /** The Space is on the core in front. */
  readonly onFrontCore: boolean;
  readonly current: boolean;
  readonly computerName: string;
  readonly spaceName: string;
  readonly tileLetter: string;
  readonly worktreeName: string;
  readonly branch: string;
}

export interface NewTerminalSubmitInput {
  readonly spaceId: string;
  readonly space: SpaceRef | null;
  readonly program: NewTerminalProgramKey;
  readonly command: string;
  readonly taskName: string;
  readonly placement: NewTerminalPlacement;
}

const DEFAULT_COMMANDS: Readonly<Record<NewTerminalProgramKey, string>> = {
  claude: "claude",
  codex: "codex",
  opencode: "opencode",
  shell: "",
};

/**
 * Returns the default CLI command string for a `DeskNewTerminal` program preset.
 */
export function defaultCommandForProgram(program: NewTerminalProgramKey): string {
  return DEFAULT_COMMANDS[program];
}

/**
 * Builds the 4-card program selector options for `DeskNewTerminal` (`claude`, `codex`,
 * `opencode`, `shell`), marking the last-used preset and unavailable agents.
 */
export function buildProgramOptions(
  lastUsed: NewTerminalProgramKey,
  availability?: AgentAvailabilityVm | null,
): readonly NewTerminalProgramOption[] {
  const isAvailable = (key: NewTerminalProgramKey): boolean => {
    if (key === "shell" || !availability) return true;
    return availability[key] !== "missing";
  };
  const subFor = (key: NewTerminalProgramKey, fallback: string): string => {
    if (!isAvailable(key)) return "Not installed";
    if (key === lastUsed) return "Last used";
    return fallback;
  };
  return [
    {
      key: "claude",
      label: "claude",
      defaultCommand: DEFAULT_COMMANDS.claude,
      subLabel: subFor("claude", ""),
      available: isAvailable("claude"),
    },
    {
      key: "codex",
      label: "codex",
      defaultCommand: DEFAULT_COMMANDS.codex,
      subLabel: subFor("codex", ""),
      available: isAvailable("codex"),
    },
    {
      key: "opencode",
      label: "opencode",
      defaultCommand: DEFAULT_COMMANDS.opencode,
      subLabel: subFor("opencode", ""),
      available: isAvailable("opencode"),
    },
    {
      key: "shell",
      label: "shell",
      defaultCommand: DEFAULT_COMMANDS.shell,
      subLabel: subFor("shell", "zsh"),
      available: true,
    },
  ];
}

/**
 * Collects selectable Computer / Space / Branch destinations from `SidebarSpacesSliceVm`
 * (or falls back to `LayoutShellSnapshot.spaces`).
 */
export function buildWhereOptions(
  sidebarSpaces?: SidebarSpacesSliceVm | null,
  layout?: LayoutShellSnapshot | null,
): readonly NewTerminalWhereOption[] {
  const options: NewTerminalWhereOption[] = [];
  if (sidebarSpaces && sidebarSpaces.computers.length > 0) {
    for (const group of sidebarSpaces.computers) {
      for (const space of group.online ? group.spaces.filter(({ online }) => online) : []) {
        const displayName = space.displayName || "Space";
        const onFrontCore =
          space.environmentId === sidebarSpaces.activeEnvironmentId &&
          space.coreId === sidebarSpaces.activeCoreId;
        options.push({
          spaceId: space.spaceId,
          space,
          onFrontCore,
          current: onFrontCore && space.spaceId === sidebarSpaces.activeSpaceId,
          computerName: [group.name || "This computer", space.machineName]
            .filter(Boolean)
            .join(" / "),
          spaceName: displayName,
          tileLetter: (displayName.charAt(0) || "S").toUpperCase(),
          worktreeName: space.nested ? displayName : "",
          branch: space.branch ?? "",
        });
      }
    }
  }
  if (options.length === 0 && layout && layout.spaces.length > 0) {
    for (const space of layout.spaces) {
      options.push({
        spaceId: space.id,
        space: null,
        onFrontCore: true,
        current: space.id === layout.activeSpaceId,
        computerName: "This computer",
        spaceName: space.name || "Space",
        tileLetter: (space.name.charAt(0) || "S").toUpperCase(),
        worktreeName: "",
        branch: "",
      });
    }
  }
  if (options.length === 0) {
    options.push({
      spaceId: "",
      space: null,
      onFrontCore: true,
      current: true,
      computerName: "This computer",
      spaceName: "Default",
      tileLetter: "S",
      worktreeName: "",
      branch: "",
    });
  }
  return options;
}

/**
 * Builds the `SigoLayout.dispatch` JSON payload for creating a terminal from `DeskNewTerminal`.
 */
export function buildCreateTerminalIntent(input: NewTerminalSubmitInput): Record<string, unknown> {
  const trimmedCommand = input.command.trim();
  const trimmedName = input.taskName.trim();
  const command =
    trimmedCommand.length > 0
      ? trimmedCommand
      : input.program === "shell"
        ? undefined
        : defaultCommandForProgram(input.program);

  if (input.placement === "splitRight" || input.placement === "splitBelow") {
    return {
      type: "createSplit",
      direction: input.placement === "splitRight" ? "right" : "down",
      ...(command !== undefined ? { command } : {}),
      ...(trimmedName.length > 0 ? { name: trimmedName } : {}),
    };
  }

  return {
    type: "createTab",
    ...(input.space
      ? spaceIntent(input.space)
      : input.spaceId.length > 0 && { spaceId: input.spaceId }),
    ...(command !== undefined ? { command } : {}),
    ...(trimmedName.length > 0 ? { name: trimmedName } : {}),
  };
}
