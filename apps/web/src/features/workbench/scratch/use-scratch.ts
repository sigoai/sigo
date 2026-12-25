import type { LayoutNode } from "@sigo/layout/contract";
import { useStore } from "@sigo/state/react";
import { removeScratch, summonScratch } from "@sigo/terminals/client";
import type { TerminalDirectory } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import type { EnvironmentClient } from "../../environment/environment-api.ts";
import { useEnvironmentTopology } from "../../environment/environment-projection.ts";
import { isComputerLive } from "../../environment/use-computer-places.ts";
import { useShortcut } from "../../keyboard/shortcuts.ts";
import { focusedRoot } from "../focused-root.ts";
import { focusFrontPane } from "../front-pane-focus.ts";
import { Scratch, type ScratchRoot } from "./scratch.ts";

type Core = TerminalDirectory["cores"][number];

/** Whether Scratch can open here, and the way in and out. */
export interface ScratchControl {
  readonly scratch: Scratch;
  readonly open: boolean;
  readonly toggle: () => void;
  readonly hide: () => void;
  /** Why it cannot open here. */
  readonly unavailable: string | undefined;
  readonly sheet: RefObject<HTMLElement | null>;
}

const createScratch = ({ rpc }: EnvironmentClient) =>
  new Scratch({
    summon: (target, signal) => summonScratch(rpc, target, signal),
    remove: (reference) => removeScratch(rpc, reference),
  });

function rootOf(
  client: EnvironmentClient,
  core: Core,
  spaceId: string,
  pane: LayoutNode | undefined,
): ScratchRoot {
  const { environmentId } = client.target;
  const target = focusedRoot({ environmentId, coreId: core.coreId, spaceId }, pane);
  const terminalId = pane?.content?.terminal;
  const folder = core.terminals.find((each) => each.terminalId === terminalId)?.cwd;
  return { key: JSON.stringify([target, folder]), target };
}

/** The Scratch terminal of the page of a core (decision 0113). It follows the focused pane while it is open. */
export function useScratch(
  client: EnvironmentClient,
  core: Core,
  spaceId: string,
  /** The focused pane of the tab in front. */
  pane: LayoutNode | undefined,
): ScratchControl {
  const [current, setCurrent] = useState(() => ({ client, scratch: createScratch(client) }));
  // Signing out or reconnecting replaces the client; what it asked for ends with it.
  if (current.client !== client) setCurrent({ client, scratch: createScratch(client) });
  const { scratch } = current;
  useEffect(() => scratch.dispose, [scratch]);

  const root = rootOf(client, core, spaceId, pane);
  const follow = useEffectEvent(() => scratch.follow(root));
  useEffect(() => follow(), [scratch, root.key]);

  const sheet = useRef<HTMLElement>(null);
  const opener = useRef<Element | null>(null);
  const open = useStore(scratch.store, (state) => state.open);
  useEffect(() => {
    if (!open) return;
    // The person may have put the keyboard elsewhere before. In a sheet that was just hidden the
    // browser still names the element that had it.
    return () => {
      const { activeElement } = document;
      const inSheet = activeElement?.closest('[data-slot="scratch-sheet"]');
      if (activeElement && activeElement !== document.body && !inSheet) return;
      const back = opener.current;
      opener.current = null;
      const usable = back?.isConnected && !back.closest("[hidden], [inert]");
      const inWork = back?.closest(
        '[data-slot="pane"][data-focused="true"], [data-slot="terminal-peek"], [data-slot="file-peek"]',
      );
      if (usable && inWork && back instanceof HTMLElement) back.focus({ preventScroll: true });
      else focusFrontPane();
    };
  }, [open]);

  // Another device can make it a pane, and then the computer no longer lists it as Scratch.
  const placed = useStore(
    scratch.store,
    ({ session }) =>
      session?.reference.coreId === core.coreId &&
      core.terminals.some(
        (each) =>
          each.terminalId === session.reference.terminalId &&
          each.state === "live" &&
          !each.scratch,
      ),
  );
  useEffect(() => {
    if (placed) scratch.placed();
  }, [placed, scratch]);

  const live = isComputerLive(useEnvironmentTopology(client, false, true));
  // The computer reads the folder of a terminal on its own disk (`summon_scratch` in sigo-workbench).
  const remote = core.machine && "Not on remote machines";
  const unavailable = remote ?? (live ? undefined : "Computer offline");
  const { hide } = scratch;
  function toggle() {
    if (open) return hide();
    if (unavailable) return;
    opener.current = document.activeElement;
    scratch.open(root);
  }
  useShortcut("toggle-scratch", toggle, {
    available: open || unavailable === undefined,
    ...(unavailable && { unavailableReason: unavailable }),
  });
  return { scratch, open, toggle, hide, unavailable, sheet };
}
