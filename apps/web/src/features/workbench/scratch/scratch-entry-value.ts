import type { TerminalDirectory } from "@sigo/terminals/contract";

import type { ScratchSession } from "./scratch-state.ts";

// Context value for the Scratch entry slot: whether Scratch can open or summon here, and its session.

interface ScratchEntryInput {
  readonly enabled: boolean;
  readonly environmentId: string;
  readonly visible: boolean;
  readonly canSummon: boolean;
  readonly offline: boolean;
  readonly coreLost: boolean;
  readonly directory: TerminalDirectory | undefined;
  readonly session: ScratchSession | null;
  readonly onToggle: () => void;
}

export function scratchEntryValue(input: ScratchEntryInput) {
  if (!input.enabled) return null;
  return {
    environmentId: input.environmentId,
    availability: {
      open: input.visible,
      canSummon: input.canSummon,
      offline: input.offline,
      coreLost: input.coreLost,
    },
    directory: input.directory,
    session: input.session,
    // Same `toggle-scratch` Command as the key and the native menu.
    onToggle: input.onToggle,
  };
}
