import type { BrainSubmissionHandle } from "@sigo/bot-tooling";

import type { BotStreamEvent } from "../contract.ts";
import type { ActiveTurnTracker, TrackedSubmission, TurnMeta } from "./bot-turn-types.ts";

export interface BotServiceState {
  revision: number;
  closed: boolean;
  readonly listeners: Set<(event: BotStreamEvent) => void>;
  readonly activeTurns: Map<string, ActiveTurnTracker>;
  readonly turnTrackers: Map<string, Set<ActiveTurnTracker>>;
  readonly subscriptions: Map<string, Promise<() => Promise<void>>>;
  readonly trackedSubmissions: WeakMap<BrainSubmissionHandle, TrackedSubmission>;
  readonly pendingSettlements: Set<Promise<void>>;
  readonly recoveryBlocked: Set<string>;
  readonly turnMeta: Map<string, TurnMeta>;
  readonly publishedReadiness: Map<string, string>;
}

export function createBotServiceState(): BotServiceState {
  return {
    revision: 0,
    closed: false,
    listeners: new Set(),
    activeTurns: new Map(),
    turnTrackers: new Map(),
    subscriptions: new Map(),
    trackedSubmissions: new WeakMap(),
    pendingSettlements: new Set(),
    recoveryBlocked: new Set(),
    turnMeta: new Map(),
    publishedReadiness: new Map(),
  };
}

export function nextRevision(state: BotServiceState): number {
  state.revision += 1;
  return state.revision;
}

export function emitEvent(state: BotServiceState, event: BotStreamEvent): void {
  for (const listener of state.listeners) {
    try {
      listener(event);
    } catch {
      // Isolate subscriber exceptions so one failing stream does not disrupt other observers.
    }
  }
}
