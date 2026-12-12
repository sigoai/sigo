import { createKeyedStore, type KeyedStore } from "@sigo/state";
import { useKeyedStore, type RemoteAccessScope } from "@sigo/state/react";
import { useEffect, useEffectEvent } from "react";

import type { TerminalInputPane } from "./storage/terminal-input-storage.ts";
import { terminalInputPane, type TerminalDraftTarget } from "./terminal-drafts.ts";
import {
  INITIAL_INPUT_WAY_STATE,
  reduceInputWay,
  type InputWayEvent,
  type InputWayState,
  type TerminalInputWay,
} from "./terminal-input-way-machine.ts";

// Which way of typing a phone terminal pane uses (SIGO-717, decisions 0128 section 3 and 0129 section 5): the
// Message box by default, Direct typing after a manual switch, in a full-screen program, or with a hardware
// keyboard attached (SIGO-719, rules in `terminal-input-way-machine.ts`). Each pane keeps its state in memory until
// the pane closes (`forgetClosedPanes`).

export type { TerminalInputWay } from "./terminal-input-way-machine.ts";

/** Screen and hardware keyboard reports; manual switches go through `choose`. */
export type InputWayObservation = Exclude<InputWayEvent, { type: "manual" }>;

export interface TerminalInputWayStore {
  /** The pane's way of typing; the Message box until something switches it. */
  get(target: TerminalDraftTarget): TerminalInputWay;
  /** Remembers a manual switch for this pane. */
  choose(target: TerminalDraftTarget, way: TerminalInputWay): void;
  /** Applies the pane's current screen or the device's hardware keyboard state. */
  observe(target: TerminalDraftTarget, observation: InputWayObservation): void;
  /** Drops the pane's state (pane closed). */
  forget(target: TerminalDraftTarget): void;
  /** Panes in `scope` with remembered state. */
  panes(scope: RemoteAccessScope): TerminalInputPane[];
  /** Calls `listener` whenever this pane's way changes. */
  subscribe(target: TerminalDraftTarget, listener: () => void): () => void;
  /** Remembered state by pane key, for keyed React subscriptions. */
  readonly byPane: Pick<KeyedStore<string, InputWayState>, "get" | "subscribe">;
}

function paneKey(pane: TerminalInputPane): string {
  return JSON.stringify([pane.scope.origin, pane.scope.environmentId, pane.coreId, pane.address]);
}

function keyOf(target: TerminalDraftTarget): string {
  return paneKey(terminalInputPane(target));
}

export function createTerminalInputWayStore(): TerminalInputWayStore {
  const states = createKeyedStore<string, InputWayState>();
  const panes = new Map<string, TerminalInputPane>();

  function apply(target: TerminalDraftTarget, event: InputWayEvent) {
    const pane = terminalInputPane(target);
    const key = paneKey(pane);
    const current = states.get(key) ?? INITIAL_INPUT_WAY_STATE;
    const next = reduceInputWay(current, event);
    if (next === current) return;
    panes.set(key, pane);
    states.set(key, next);
  }

  return {
    get(target) {
      return (states.get(keyOf(target)) ?? INITIAL_INPUT_WAY_STATE).way;
    },
    choose(target, way) {
      apply(target, { type: "manual", way });
    },
    observe(target, observation) {
      apply(target, observation);
    },
    forget(target) {
      const key = keyOf(target);
      panes.delete(key);
      states.delete(key);
    },
    panes(scope) {
      return [...panes.values()].filter(
        (pane) =>
          pane.scope.origin === scope.origin && pane.scope.environmentId === scope.environmentId,
      );
    },
    subscribe(target, listener) {
      return states.subscribe(keyOf(target), () => listener());
    },
    byPane: states,
  };
}

export const terminalInputWays = createTerminalInputWayStore();

/**
 * The pane's way of typing, a manual switch for it, and a way to report the pane's screen. The device's hardware
 * keyboard state applies during render, so a pane opened with a keyboard attached starts in Direct typing, and is
 * committed to the pane's state after render.
 */
export function useTerminalInputWay(
  target: TerminalDraftTarget,
  { hardwareKeyboard }: { hardwareKeyboard: boolean },
  store: TerminalInputWayStore = terminalInputWays,
): {
  way: TerminalInputWay;
  choose: (way: TerminalInputWay) => void;
  observeScreen: (alternate: boolean) => void;
} {
  const key = keyOf(target);
  const stored = useKeyedStore(store.byPane, key, (value) => value) ?? INITIAL_INPUT_WAY_STATE;
  const keyboard: InputWayObservation = { type: "hardwareKeyboard", connected: hardwareKeyboard };
  const commitKeyboard = useEffectEvent(() => store.observe(target, keyboard));
  useEffect(() => commitKeyboard(), [key, hardwareKeyboard]);
  const commit = (event: InputWayEvent) => {
    store.observe(target, keyboard);
    if (event.type === "manual") store.choose(target, event.way);
    else store.observe(target, event);
  };
  return {
    way: reduceInputWay(stored, keyboard).way,
    choose: (way) => commit({ type: "manual", way }),
    observeScreen: (alternate) => commit({ type: "screen", alternate }),
  };
}
