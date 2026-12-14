import type { BrainStreamEvent, BrainSubmissionHandle } from "@sigo/bot-tooling";

import type {
  BotActivityEntry,
  BotReplyPart,
  BotTurnTerminalStatus,
  StopBotTurnResponse,
} from "../contract.ts";

export interface ActiveTurnTracker {
  readonly turnId: string;
  startedAt: number;
  readonly parts: Map<string, BotReplyPart>;
  generationOwnerId: string | undefined;
  started: boolean;
  readonly bufferedEvents: BrainStreamEvent[];
  readonly activated: Promise<void>;
  activate(): void;
  readonly openingActivities: BotActivityEntry[];
  readonly partAttempts: Map<string, number>;
  finished: BotTurnTerminalStatus | undefined;
  stop: Promise<StopBotTurnResponse> | undefined;
  stoppedPartial: string | undefined;
  readonly tools: Map<string, Extract<BotReplyPart, { kind: "activity" }>>;
  readonly openToolParts: Set<string>;
  readonly activeTools: Map<string, string>;
  phase: "thinking" | "writing";
  readonly handles: Map<BrainSubmissionHandle, Promise<void>>;
  readonly admissions: Set<Promise<BrainSubmissionHandle>>;
  readonly settledAnswerIds: Set<string>;
}

export interface TrackedSubmission {
  readonly turnId: string;
  tracker: ActiveTurnTracker;
}

export interface TurnMeta {
  readonly kind: "user" | "system";
  readonly modelSlot: "brain" | "routineCheap";
  readonly startedAt: number;
}

export function createTracker(
  trackers: Set<ActiveTurnTracker>,
  turnId: string,
  startedAt: number,
  activityOnStart?: BotActivityEntry,
): ActiveTurnTracker {
  let activate: (() => void) | undefined;
  const activated = new Promise<void>((resolve) => {
    activate = resolve;
  });
  const tracker: ActiveTurnTracker = {
    turnId,
    startedAt,
    parts: new Map(),
    generationOwnerId: undefined,
    started: false,
    bufferedEvents: [],
    activated,
    activate: () => activate?.(),
    openingActivities: activityOnStart ? [activityOnStart] : [],
    partAttempts: new Map(),
    finished: undefined,
    stop: undefined,
    stoppedPartial: undefined,
    tools: new Map(),
    openToolParts: new Set(),
    activeTools: new Map(),
    phase: "thinking",
    handles: new Map(),
    admissions: new Set(),
    settledAnswerIds: new Set(),
  };
  trackers.add(tracker);
  return tracker;
}
