import { randomUUID } from "node:crypto";

import type { BrainStreamEvent } from "@sigo/bot-tooling";
import type { SqliteExecutor } from "@sigo/sqlite-store";

import {
  formatWorkedDuration,
  type BotActivityEntry,
  type BotConversationItem,
  type BotReplyPart,
  type BotStreamEvent,
  type BotSummary,
} from "../contract.ts";
import type { BotStore } from "../infrastructure/bot-store.ts";
import type { BotServiceState } from "./bot-service-state.ts";
import type { ActiveTurnTracker } from "./bot-turn-types.ts";

export interface TurnPartDeps {
  readonly state: BotServiceState;
  readonly store: BotStore;
  readonly clock: () => number;
  readonly emit: (event: BotStreamEvent) => void;
  readonly nextRev: () => number;
}

export interface TurnParts {
  startReplyPart(botId: string, tracker: ActiveTurnTracker, part: BotReplyPart): void;
  completeReplyPart(botId: string, tracker: ActiveTurnTracker, part: BotReplyPart): void;
  appendActivitySummary(
    botId: string,
    tracker: ActiveTurnTracker,
    finishedAt: number,
    tx?: SqliteExecutor,
  ): { readonly item: BotConversationItem; readonly bot: BotSummary };
  persistTerminalActivity(botId: string, tracker: ActiveTurnTracker, finishedAt: number): void;
  publishActivity(botId: string, tracker: ActiveTurnTracker, entry: BotActivityEntry): void;
  publishStatus(botId: string, tracker: ActiveTurnTracker): void;
  updateTool(tracker: ActiveTurnTracker, event: Extract<BrainStreamEvent, { kind: "tool" }>): void;
  completeOpenToolParts(botId: string, tracker: ActiveTurnTracker): void;
  setReplyPhase(botId: string, tracker: ActiveTurnTracker, phase: "thinking" | "writing"): void;
  updateReplyText(
    tracker: ActiveTurnTracker,
    event: Extract<BrainStreamEvent, { kind: "partial" }>,
  ): void;
  applyBrainEvent(tracker: ActiveTurnTracker, event: BrainStreamEvent): void;
  activateTracker(botId: string, tracker: ActiveTurnTracker): void;
  activatePendingTracker(botId: string): void;
}

export function createTurnParts(deps: TurnPartDeps): TurnParts {
  const { store } = deps;
  const { clock, emit, nextRev } = deps;

  function startReplyPart(botId: string, tracker: ActiveTurnTracker, part: BotReplyPart): void {
    tracker.parts.set(part.id, part);
    emit({
      kind: "part_started",
      revision: nextRev(),
      botId,
      turnId: tracker.turnId,
      startedAt: tracker.startedAt,
      part,
    });
  }

  function completeReplyPart(botId: string, tracker: ActiveTurnTracker, part: BotReplyPart): void {
    tracker.parts.set(part.id, part);
    emit({ kind: "part_completed", revision: nextRev(), botId, turnId: tracker.turnId, part });
  }

  function appendActivitySummary(
    botId: string,
    tracker: ActiveTurnTracker,
    finishedAt: number,
    tx?: SqliteExecutor,
  ) {
    const durationMs = Math.max(0, finishedAt - tracker.startedAt);
    return store.appendItem(
      botId,
      {
        kind: "activity_summary",
        id: `item_${randomUUID().slice(0, 12)}`,
        turnId: tracker.turnId,
        label: formatWorkedDuration(durationMs),
        durationMs,
        entries: [...tracker.parts.values()].flatMap((part) =>
          part.kind === "activity" ? part.entries : [],
        ),
        createdAt: finishedAt,
      },
      { activityAt: finishedAt },
      tx,
    );
  }

  function persistTerminalActivity(botId: string, tracker: ActiveTurnTracker, finishedAt: number) {
    const { item } = appendActivitySummary(botId, tracker, finishedAt);
    emit({ kind: "conversation_item", revision: nextRev(), botId, item });
  }

  function publishActivity(
    botId: string,
    tracker: ActiveTurnTracker,
    entry: BotActivityEntry,
  ): void {
    if (tracker.finished) return;
    const part = { kind: "activity", id: `activity_${randomUUID()}`, entries: [entry] } as const;
    completeReplyPart(botId, tracker, part);
  }

  function publishStatus(botId: string, tracker: ActiveTurnTracker): void {
    const toolName = [...tracker.activeTools.values()].at(-1);
    const status = toolName ? "tool" : tracker.phase;
    const current = tracker.parts.get("status");
    if (current?.kind === "status" && current.status === status && current.toolName === toolName) {
      return;
    }
    completeReplyPart(botId, tracker, {
      id: "status",
      kind: "status",
      status,
      ...(toolName && { toolName }),
    });
  }

  function updateTool(
    tracker: ActiveTurnTracker,
    { botId, callId, name, status }: Extract<BrainStreamEvent, { kind: "tool" }>,
  ): void {
    const toolName = name.slice(0, 128);
    if (!toolName) return;
    let part = tracker.tools.get(callId);
    if (!part) {
      const id = `tool_${randomUUID()}`;
      part = {
        kind: "activity",
        id,
        entries: [{ kind: "tool_activity", id, toolName, summary: toolName, createdAt: clock() }],
      };
      tracker.tools.set(callId, part);
      tracker.openToolParts.add(part.id);
      startReplyPart(botId, tracker, part);
      if (status !== "done") {
        tracker.phase = "thinking";
        tracker.activeTools.set(callId, toolName);
      }
    }
    if (status === "done" && tracker.openToolParts.delete(part.id)) {
      tracker.activeTools.delete(callId);
      completeReplyPart(botId, tracker, part);
    }
    publishStatus(botId, tracker);
  }

  function completeOpenToolParts(botId: string, tracker: ActiveTurnTracker): void {
    for (const id of tracker.openToolParts) {
      const part = tracker.parts.get(id);
      if (part) completeReplyPart(botId, tracker, part);
    }
    tracker.openToolParts.clear();
  }

  function setReplyPhase(botId: string, tracker: ActiveTurnTracker, phase: "thinking" | "writing") {
    tracker.activeTools.clear();
    tracker.phase = phase;
    publishStatus(botId, tracker);
  }

  function updateReplyText(
    tracker: ActiveTurnTracker,
    { botId, partId, attempt, text }: Extract<BrainStreamEvent, { kind: "partial" }>,
  ): void {
    const priorAttempt = tracker.partAttempts.get(partId);
    if (priorAttempt !== undefined && attempt < priorAttempt) return;
    const retried = priorAttempt !== undefined && attempt !== priorAttempt;
    if (retried) completeOpenToolParts(botId, tracker);
    tracker.partAttempts.set(partId, attempt);
    const existing = tracker.parts.get(partId);
    let previous = existing?.kind === "text" ? existing.text : "";
    if (text !== previous || retried) {
      setReplyPhase(botId, tracker, text ? "writing" : "thinking");
    }
    if (!existing) {
      if (!text) return;
      startReplyPart(botId, tracker, { id: partId, kind: "text", text: "" });
    }
    if (previous && (priorAttempt !== attempt || !text.startsWith(previous))) {
      previous = "";
      tracker.parts.set(partId, { id: partId, kind: "text", text: "" });
      emit({ kind: "part_reset", revision: nextRev(), botId, turnId: tracker.turnId, partId });
    }
    const delta = text.slice(previous.length);
    if (!delta) return;

    tracker.parts.set(partId, { id: partId, kind: "text", text });
    emit({
      kind: "part_delta",
      revision: nextRev(),
      botId,
      turnId: tracker.turnId,
      partId,
      offset: previous.length,
      delta,
    });
  }

  function applyBrainEvent(tracker: ActiveTurnTracker, event: BrainStreamEvent): void {
    if (event.kind === "partial") updateReplyText(tracker, event);
    if (event.kind === "tool") updateTool(tracker, event);
    if (event.kind === "thinking") setReplyPhase(event.botId, tracker, "thinking");
  }

  function activateTracker(botId: string, tracker: ActiveTurnTracker): void {
    tracker.started = true;
    deps.state.activeTurns.set(botId, tracker);
    startReplyPart(botId, tracker, { id: "status", kind: "status", status: "thinking" });
    for (const entry of tracker.openingActivities.splice(0)) publishActivity(botId, tracker, entry);
    for (const event of tracker.bufferedEvents.splice(0)) applyBrainEvent(tracker, event);
    tracker.activate();
  }

  function activatePendingTracker(botId: string): void {
    const active = deps.state.activeTurns.get(botId);
    if (active && !active.finished) return;
    const next = [...(deps.state.turnTrackers.get(botId) ?? [])].find(
      (tracker) => !tracker.finished && tracker.started,
    );
    if (next) activateTracker(botId, next);
  }

  return {
    startReplyPart,
    completeReplyPart,
    appendActivitySummary,
    persistTerminalActivity,
    publishActivity,
    publishStatus,
    updateTool,
    completeOpenToolParts,
    setReplyPhase,
    updateReplyText,
    applyBrainEvent,
    activateTracker,
    activatePendingTracker,
  };
}
