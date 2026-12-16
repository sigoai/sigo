import type { TerminalDirectory } from "@sigo/terminals/contract";
import { useState } from "react";

import { useEffectiveFocusedRoot } from "../focused-root.ts";
import { scratchKnownRootKey } from "./scratch-entry-model.ts";
import type { ScratchSession } from "./scratch-state.ts";

// Context value for the Scratch menu item and the canonical root learned from a prior summon.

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

export function useScratchEntryValue(input: ScratchEntryInput) {
  const knownRoot = useScratchKnownRoot(input.session);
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
    knownRoot,
    // Same `toggle-scratch` Command as the key and the native menu.
    onToggle: input.onToggle,
  };
}

export function useScratchKnownRoot(session: ScratchSession | null) {
  const focusedRoot = useEffectiveFocusedRoot();
  const focusKey = scratchKnownRootKey(focusedRoot);
  const [knownRoots, setKnownRoots] = useState<Readonly<Record<string, string>>>({});
  if (
    session &&
    focusKey &&
    focusedRoot &&
    session.reference.environmentId === focusedRoot.environmentId &&
    session.reference.coreId === focusedRoot.coreId &&
    knownRoots[focusKey] !== session.root
  ) {
    setKnownRoots((current) => ({ ...current, [focusKey]: session.root }));
  }
  const root = focusKey ? knownRoots[focusKey] : undefined;
  return focusedRoot && root ? { coreId: focusedRoot.coreId, root } : null;
}
