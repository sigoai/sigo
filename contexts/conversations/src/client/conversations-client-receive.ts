import {
  decodeConversationsResponse,
  isUnknownConversationsResponse,
  type ConversationAnswerFailure,
  type ConversationCommand,
  type ConversationConfigFailure,
  type ConversationImageFailure,
  type ConversationStopFailure,
  type ConversationsEndReason,
} from "../contract.ts";
import { appendConversationDisplay } from "../offline-display.ts";
import {
  FINAL_END_REASONS,
  matches,
  type ConversationSendOutcome,
  type ConversationState,
  type ConversationsClientOptions,
  type Subscription,
} from "./conversations-client-types.ts";

interface ConversationReceiverOptions {
  onEnd: ConversationsClientOptions["onEnd"];
  sends: Map<number, (outcome: ConversationSendOutcome) => void>;
  stops: Map<number, (outcome: "stopped" | ConversationStopFailure) => void>;
  answers: Map<number, (outcome: "sent" | ConversationAnswerFailure) => void>;
  configs: Map<number, (outcome: "set" | ConversationConfigFailure) => void>;
  images: Map<number, (outcome: { path: string } | ConversationImageFailure) => void>;
  commandLists: Map<number, (commands: readonly ConversationCommand[]) => void>;
  suggestions: Map<number, (text: string | undefined) => void>;
  disconnect: (reason: ConversationsEndReason | undefined) => void;
  bySubscriptionId: (id: number) => Subscription | undefined;
  setState: (subscription: Subscription, state: ConversationState) => void;
}
export function createConversationReceiver(
  options: ConversationReceiverOptions,
): (data: string | Uint8Array) => void {
  const {
    sends,
    stops,
    answers,
    configs,
    images,
    commandLists,
    suggestions,
    disconnect,
    bySubscriptionId,
    setState,
  } = options;
  const receive = (data: string | Uint8Array): void => {
    const frame = decodeConversationsResponse(data);
    // A newer Host daemon's message this client does not know is skipped, not a broken channel.
    if (!frame)
      return isUnknownConversationsResponse(data) ? undefined : disconnect("protocol_error");
    if (frame.op === "unsupported") {
      // An older Host daemon without this request: it settles as not available, never retried.
      if (frame.seq === undefined) return;
      sends.get(frame.seq)?.("unavailable");
      stops.get(frame.seq)?.("unavailable");
      answers.get(frame.seq)?.("unavailable");
      configs.get(frame.seq)?.("unavailable");
      images.get(frame.seq)?.("unavailable");
      commandLists.get(frame.seq)?.([]);
      suggestions.get(frame.seq)?.(undefined);
      for (const pending of [sends, stops, answers, configs, images, commandLists, suggestions])
        pending.delete(frame.seq);
      return;
    }
    if (frame.op === "end") {
      options.onEnd?.(frame.reason);
      return disconnect(FINAL_END_REASONS.has(frame.reason) ? frame.reason : undefined);
    }
    if (frame.op === "sent" || frame.op === "send_failed") {
      const outcome: ConversationSendOutcome =
        frame.op === "sent"
          ? "sent"
          : frame.reason === "has_draft"
            ? { ok: false, reason: "has_draft", draft: frame.draft ?? "" }
            : frame.reason;
      sends.get(frame.seq)?.(outcome);
      sends.delete(frame.seq);
      return;
    }
    if (frame.op === "stopped" || frame.op === "stop_failed") {
      stops.get(frame.seq)?.(frame.op === "stopped" ? "stopped" : frame.reason);
      stops.delete(frame.seq);
      return;
    }
    if (frame.op === "answered" || frame.op === "answer_failed") {
      answers.get(frame.seq)?.(frame.op === "answered" ? "sent" : frame.reason);
      answers.delete(frame.seq);
      return;
    }
    if (frame.op === "config_set" || frame.op === "config_failed") {
      configs.get(frame.seq)?.(frame.op === "config_set" ? "set" : frame.reason);
      configs.delete(frame.seq);
      return;
    }
    if (frame.op === "commands") {
      commandLists.get(frame.seq)?.(frame.commands);
      commandLists.delete(frame.seq);
      return;
    }
    if (frame.op === "suggestion") {
      suggestions.get(frame.seq)?.(frame.text);
      suggestions.delete(frame.seq);
      return;
    }
    if (frame.op === "image_saved" || frame.op === "image_failed") {
      images.get(frame.seq)?.(frame.op === "image_saved" ? { path: frame.path } : frame.reason);
      images.delete(frame.seq);
      return;
    }
    const subscription = bySubscriptionId(frame.id);
    if (!subscription) return;
    if (frame.op === "display") {
      const display = subscription.display;
      if (!display || (display.mode === "metadata" && frame.value.entries.length > 0)) return;
      const previous = subscription.displayBase;
      if (
        frame.from &&
        (!previous ||
          !matches(previous.cursor, frame.from) ||
          previous.value.conversationId !== frame.value.conversationId)
      ) {
        delete subscription.displayBase;
        return;
      }
      const value =
        frame.from && previous
          ? appendConversationDisplay(previous.value, frame.value)
          : frame.value;
      subscription.displayBase = { cursor: frame.cursor, value };
      display.cache.save(value, frame.cursor);
      return;
    }
    if (frame.op === "opened") {
      const previous = subscription.state;
      if (
        frame.from &&
        (!frame.cursor ||
          !matches(subscription.cursor, frame.from) ||
          previous.status !== "open" ||
          previous.conversationId !== frame.conversationId)
      ) {
        delete subscription.cursor;
        disconnect(undefined);
        return;
      }
      if (frame.cursor) subscription.cursor = frame.cursor;
      else delete subscription.cursor;
      const entries =
        frame.from && previous.status === "open"
          ? [...previous.entries, ...frame.entries]
          : frame.entries;
      const opened: ConversationState = {
        status: "open",
        conversationId: frame.conversationId,
        entries,
        ...(frame.more && { older: "available" as const }),
        ...(frame.from &&
          previous.status === "open" &&
          previous.needsTerminal && { needsTerminal: previous.needsTerminal }),
      };
      if (frame.configFollows) subscription.opening = opened;
      else setState(subscription, opened);
    } else if (frame.op === "older") {
      const state = subscription.state;
      if (state.status !== "open") return;
      const seen = new Set(state.entries.map(({ id }) => id));
      setState(subscription, {
        status: "open",
        conversationId: state.conversationId,
        entries: [...frame.entries.filter(({ id }) => !seen.has(id)), ...state.entries],
        ...(frame.more && { older: "available" as const }),
        ...(state.config && { config: state.config }),
        ...(state.needsTerminal && { needsTerminal: state.needsTerminal }),
      });
    } else if (frame.op === "config") {
      const state = subscription.opening ?? subscription.state;
      if (state.status !== "open" && state.status !== "notStarted") return;
      setState(subscription, { ...state, config: frame.options });
    } else if (frame.op === "needs_terminal") {
      const reason = frame.active ? (frame.reason ?? "unrecognized_prompt") : undefined;
      if (subscription.opening) {
        const opening = subscription.opening;
        if (reason !== undefined) {
          if (opening.needsTerminal?.reason !== reason) {
            subscription.opening = { ...opening, needsTerminal: { reason } };
          }
        } else if (opening.needsTerminal) {
          const { needsTerminal: _cleared, ...rest } = opening;
          subscription.opening = rest;
        }
        return;
      }
      const state = subscription.state;
      if (state.status !== "open" && state.status !== "notStarted") return;
      if (reason !== undefined) {
        if (state.needsTerminal?.reason === reason) return;
        setState(subscription, { ...state, needsTerminal: { reason } });
      } else {
        if (!state.needsTerminal) return;
        const { needsTerminal: _cleared, ...rest } = state;
        setState(subscription, rest);
      }
    } else if (frame.op === "entries") {
      if (subscription.state.status !== "open") return;
      if (
        frame.cursor &&
        frame.cursor.generation === subscription.cursor?.generation &&
        frame.cursor.seq <= subscription.cursor.seq
      )
        return;
      if (
        frame.from &&
        (!frame.cursor ||
          !matches(subscription.cursor, frame.from) ||
          frame.cursor.generation !== frame.from.generation)
      ) {
        delete subscription.cursor;
        disconnect(undefined);
        return;
      }
      const seen = new Set(subscription.state.entries.map(({ id }) => id));
      const fresh = frame.entries.filter(({ id }) => !seen.has(id));
      if (frame.cursor) subscription.cursor = frame.cursor;
      if (fresh.length === 0 && !frame.cursor) return;
      setState(subscription, {
        ...subscription.state,
        entries: [...subscription.state.entries, ...fresh],
      });
    } else if (frame.op === "not_started") {
      delete subscription.cursor;
      setState(subscription, {
        status: "notStarted",
        ...(frame.config && { config: frame.config }),
      });
    } else if (frame.op === "unavailable") {
      delete subscription.cursor;
      setState(subscription, { status: "unavailable", reason: frame.reason });
    } else {
      setState(subscription, { status: "error", code: frame.code });
    }
  };

  return receive;
}
