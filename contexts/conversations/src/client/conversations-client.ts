import type { TopicCursor } from "@sigo/relay/contract";
import {
  MAX_TERMINAL_IMAGE_BYTES,
  TERMINAL_IMAGE_CHUNK_BYTES,
  type TerminalImageType,
  type TerminalReference,
} from "@sigo/terminals/contract";

import {
  decodeConversationsResponse,
  isUnknownConversationsResponse,
  type ConversationCommand,
  type ConversationConfigFailure,
  type ConversationConfigOption,
  type ConversationEntry,
  type ConversationImageFailure,
  type ConversationSendFailure,
  type ConversationStopFailure,
  type ConversationsEndReason,
  type ConversationsErrorCode,
  type ConversationUnavailableReason,
} from "../contract.ts";
import {
  appendConversationDisplay,
  conversationDisplaySnapshotSchema,
  type ConversationDisplayMode,
  type ConversationDisplaySnapshot,
} from "../offline-display.ts";

export interface ConversationDisplayCache {
  read(): Promise<
    { value: unknown; cursor?: TopicCursor | undefined; savedAt?: number } | undefined
  >;
  save(value: ConversationDisplaySnapshot, cursor: TopicCursor): void;
}

export interface ConversationDisplayOptions {
  readonly cache: ConversationDisplayCache;
  readonly mode: ConversationDisplayMode;
}

// React-free Chat channel client (ADR-0012, SIGO-490): one multiplexed channel per Environment, one subscription
// per watched terminal, deduplicated by entry source id. Platform shells inject the transport. A dropped channel
// reconnects with backoff and reopens every watched conversation, like the Files channel client.

export type ConversationState =
  | { readonly status: "loading" }
  /** The agent has no conversation yet; becomes `open` by itself once one starts. */
  | { readonly status: "notStarted"; readonly config?: readonly ConversationConfigOption[] }
  | {
      readonly status: "open";
      readonly conversationId: string;
      readonly entries: readonly ConversationEntry[];
      /** Earlier entries exist (`available`) or are on their way (`loading`); absent once everything is shown. */
      readonly older?: "available" | "loading" | undefined;
      /** The agent takes no images, so the composer attaches none (a Chat bridge whose agent declares no image input). */
      readonly images?: false | undefined;
      /** The agent's settings, one selector each. */
      readonly config?: readonly ConversationConfigOption[] | undefined;
    }
  | { readonly status: "unavailable"; readonly reason: ConversationUnavailableReason }
  | { readonly status: "error"; readonly code: ConversationsErrorCode }
  | { readonly status: "closed"; readonly reason?: ConversationsEndReason };

export interface ConversationsTransportEvents {
  open(): void;
  message(data: string | Uint8Array): void;
  close(): void;
}

export interface ConversationsTransport {
  send(bytes: Uint8Array<ArrayBuffer>): void;
  close(): void;
}

export interface ConversationsClientOptions {
  /** Opens the transport; call `events.open()` once it can send. May be async, and may throw. */
  readonly connect: (
    events: ConversationsTransportEvents,
  ) => ConversationsTransport | Promise<ConversationsTransport>;
  /** The channel ended for a reason the shell should act on (for example `access_revoked`). */
  readonly onEnd?: ((reason: ConversationsEndReason) => void) | undefined;
  readonly reconnectBaseDelayMs?: number | undefined;
  readonly reconnectMaxDelayMs?: number | undefined;
}

export interface ConversationsClient {
  /** Starts (or joins) a subscription; returns the unsubscribe function. The listener runs on every change. */
  watch(
    reference: TerminalReference,
    listener: (state: ConversationState) => void,
    display?: ConversationDisplayOptions,
  ): () => void;
  getState(reference: TerminalReference): ConversationState;
  /** Opens a subscription that ended in `error` again; any other state is left alone. */
  retry(reference: TerminalReference): void;
  /**
   * Types `text` into the watched terminal as paste plus Enter (ADR-0012). Only while its Chat is open or waiting for
   * a first message; a dropped channel answers `unknown`, and nothing is ever resent.
   */
  send(reference: TerminalReference, text: string): Promise<"sent" | ConversationSendFailure>;
  /**
   * Stops the agent's current turn with its own stop key (SIGO-511), under the same conditions as `send`; a dropped
   * channel answers `unknown`.
   */
  stop(reference: TerminalReference): Promise<"stopped" | ConversationStopFailure>;
  /**
   * Uploads an image pasted into the composer and saves it next to the watched terminal (decision 0090); resolves with
   * its path quoted for the terminal's shell. Aborting `signal` cancels it; a dropped channel answers `failed`.
   */
  uploadImage(
    reference: TerminalReference,
    image: { readonly type: TerminalImageType; readonly bytes: Uint8Array },
    signal?: AbortSignal,
  ): Promise<{ readonly path: string } | ConversationImageFailure>;
  /**
   * Switches an agent setting, including one offered before the first message. On success the new settings
   * are already in the state. A dropped channel answers `unknown`.
   */
  setConfig(
    reference: TerminalReference,
    configId: string,
    value: string,
  ): Promise<"set" | ConversationConfigFailure>;
  /** Asks for the page before the earliest entry shown, while the open conversation has `older: "available"`. */
  loadOlder(reference: TerminalReference): void;
  /** The slash commands the watched terminal's agent takes, for the composer's `/` menu; empty when Chat is not open. */
  commands(reference: TerminalReference): Promise<readonly ConversationCommand[]>;
  /**
   * The message the watched terminal's agent suggests sending next, read from its own input (decision 0127); none when
   * it shows none, Chat is not open, or the channel drops.
   */
  suggestion(reference: TerminalReference): Promise<string | undefined>;
  dispose(): void;
}

/** Stable key of a terminal across clients and hooks. */
export function conversationKey({ environmentId, coreId, address }: TerminalReference): string {
  return `${environmentId}/${coreId}/${address}`;
}

/** End reasons after which reconnecting cannot help: the device lost access, or the peers disagree on the protocol. */
const FINAL_END_REASONS: ReadonlySet<ConversationsEndReason> = new Set([
  "access_revoked",
  "protocol_error",
]);

interface Subscription {
  /** Wire id on the current connection; replaced when the channel reconnects. */
  id: number;
  readonly reference: TerminalReference;
  state: ConversationState;
  cursor?: TopicCursor;
  readonly display?: ConversationDisplayOptions | undefined;
  displayBase?: { cursor: TopicCursor; value: ConversationDisplaySnapshot };
  /** Publish the first open state with its settings when they arrive in the next frame. */
  opening?: Extract<ConversationState, { status: "open" }>;
  readonly listeners: Set<(state: ConversationState) => void>;
}

const encoder = new TextEncoder();

/** One object, so React's repeated store reads of an unwatched terminal see the same state. */
const LOADING: ConversationState = { status: "loading" };

function matches(cursor: TopicCursor | undefined, from: TopicCursor): boolean {
  return cursor?.generation === from.generation && cursor.seq === from.seq;
}

export function createConversationsClient(
  options: ConversationsClientOptions,
): ConversationsClient {
  const reconnectBaseMs = options.reconnectBaseDelayMs ?? 300;
  const reconnectMaxMs = options.reconnectMaxDelayMs ?? 5_000;
  const subscriptions = new Map<string, Subscription>();
  let nextId = 1;
  let transport: ConversationsTransport | undefined;
  /** Increments per connection attempt, so late events from an abandoned transport are ignored. */
  let connection = 0;
  let connecting = false;
  let ready = false;
  let disposed = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  const pending: Uint8Array<ArrayBuffer>[] = [];
  let nextSeq = 1;
  const sends = new Map<number, (outcome: "sent" | ConversationSendFailure) => void>();
  const stops = new Map<number, (outcome: "stopped" | ConversationStopFailure) => void>();
  const configs = new Map<number, (outcome: "set" | ConversationConfigFailure) => void>();
  const images = new Map<number, (outcome: { path: string } | ConversationImageFailure) => void>();
  const commandLists = new Map<number, (commands: readonly ConversationCommand[]) => void>();
  const suggestions = new Map<number, (text: string | undefined) => void>();

  // Frames wait until the transport exists and has reported open; either can happen first.
  const flush = (): void => {
    if (!ready || !transport) return;
    for (const bytes of pending.splice(0)) transport.send(bytes);
  };
  const sendFrame = (frame: unknown): void => {
    pending.push(encoder.encode(JSON.stringify(frame)));
    flush();
  };
  const setState = (subscription: Subscription, state: ConversationState): void => {
    delete subscription.opening;
    subscription.state = state;
    for (const listener of subscription.listeners) listener(state);
  };
  const bySubscriptionId = (id: number): Subscription | undefined =>
    [...subscriptions.values()].find((subscription) => subscription.id === id);
  const sendOpen = (subscription: Subscription): void => {
    const { id, display, reference } = subscription;
    const attempt = connection;
    const send = () => {
      if (
        disposed ||
        attempt !== connection ||
        id !== subscription.id ||
        subscriptions.get(conversationKey(reference)) !== subscription
      )
        return;
      const displayCursor = subscription.displayBase?.cursor;
      sendFrame({
        id,
        op: "open",
        reference,
        resume: {
          ...(subscription.cursor && { cursor: subscription.cursor }),
          ...(display && {
            display: { mode: display.mode, ...(displayCursor && { cursor: displayCursor }) },
          }),
        },
      });
    };
    if (!display || subscription.displayBase) return send();
    void display.cache
      .read()
      .then((record) => {
        if (attempt !== connection || id !== subscription.id) return;
        const parsed = conversationDisplaySnapshotSchema.safeParse(record?.value);
        if (
          record?.cursor &&
          parsed.success &&
          (display.mode === "text" || parsed.data.entries.length === 0)
        )
          subscription.displayBase = { cursor: record.cursor, value: parsed.data };
      })
      .catch(() => {})
      .then(send);
  };

  /** Drops the current connection; `final` closes every subscription, otherwise they reload after a reconnect. */
  const disconnect = (final: ConversationsEndReason | undefined): void => {
    const closing = transport;
    transport = undefined;
    connection += 1;
    connecting = false;
    ready = false;
    pending.length = 0;
    closing?.close();
    // A send in flight may or may not have reached the terminal: the user checks, nothing is replayed.
    for (const settle of sends.values()) settle("unknown");
    sends.clear();
    for (const settle of stops.values()) settle("unknown");
    stops.clear();
    for (const settle of configs.values()) settle("unknown");
    configs.clear();
    for (const settle of images.values()) settle("failed");
    images.clear();
    for (const settle of commandLists.values()) settle([]);
    commandLists.clear();
    for (const settle of suggestions.values()) settle(undefined);
    suggestions.clear();
    if (final || disposed) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
      // Closed subscriptions stay readable as `closed`; the next watch replaces them and connects again.
      for (const subscription of subscriptions.values()) {
        setState(subscription, { status: "closed", ...(final && { reason: final }) });
      }
      return;
    }
    for (const subscription of subscriptions.values()) {
      delete subscription.opening;
      if (subscription.state.status === "open" && subscription.cursor) {
        if (subscription.state.older === "loading")
          setState(subscription, { ...subscription.state, older: "available" });
      } else setState(subscription, { status: "loading" });
    }
    if (subscriptions.size > 0) scheduleReconnect();
  };

  const scheduleReconnect = (): void => {
    if (reconnectTimer !== undefined) return;
    const delay = Math.min(reconnectBaseMs * 2 ** reconnectAttempt, reconnectMaxMs);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      if (disposed || subscriptions.size === 0) return;
      connect();
      for (const subscription of subscriptions.values()) {
        subscription.id = nextId++;
        sendOpen(subscription);
      }
    }, delay);
  };

  const connect = (): void => {
    if (connecting || transport) return;
    connecting = true;
    const attempt = ++connection;
    const current = (): boolean => attempt === connection;
    const events: ConversationsTransportEvents = {
      open: () => {
        if (!current()) return;
        ready = true;
        reconnectAttempt = 0;
        flush();
      },
      close: () => {
        if (current()) disconnect(undefined);
      },
      message: (data) => {
        if (current()) receive(data);
      },
    };
    // `connect` may throw synchronously as well as reject; both mean this attempt failed.
    void Promise.resolve()
      .then(() => options.connect(events))
      .then(
        (opened) => {
          if (!current()) return opened.close();
          connecting = false;
          transport = opened;
          flush();
        },
        () => {
          if (current()) disconnect(undefined);
        },
      );
  };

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
      configs.get(frame.seq)?.("unavailable");
      images.get(frame.seq)?.("unavailable");
      commandLists.get(frame.seq)?.([]);
      suggestions.get(frame.seq)?.(undefined);
      for (const pending of [sends, stops, configs, images, commandLists, suggestions])
        pending.delete(frame.seq);
      return;
    }
    if (frame.op === "end") {
      options.onEnd?.(frame.reason);
      return disconnect(FINAL_END_REASONS.has(frame.reason) ? frame.reason : undefined);
    }
    if (frame.op === "sent" || frame.op === "send_failed") {
      sends.get(frame.seq)?.(frame.op === "sent" ? "sent" : frame.reason);
      sends.delete(frame.seq);
      return;
    }
    if (frame.op === "stopped" || frame.op === "stop_failed") {
      stops.get(frame.seq)?.(frame.op === "stopped" ? "stopped" : frame.reason);
      stops.delete(frame.seq);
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
        ...(frame.images === false && { images: false as const }),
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
        ...(state.images === false && { images: false as const }),
        ...(state.config && { config: state.config }),
      });
    } else if (frame.op === "config") {
      const state = subscription.opening ?? subscription.state;
      if (state.status !== "open" && state.status !== "notStarted") return;
      setState(subscription, { ...state, config: frame.options });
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

  return {
    watch(reference, listener, display) {
      const key = conversationKey(reference);
      let subscription = subscriptions.get(key);
      if (subscription?.state.status === "closed") subscription = undefined;
      if (!subscription) {
        subscription = {
          id: nextId++,
          reference: { ...reference },
          display,
          state: { status: "loading" },
          listeners: new Set(),
        };
        subscriptions.set(key, subscription);
        // While a reconnect is scheduled, the timer reopens every subscription, including this one.
        if (reconnectTimer === undefined) {
          connect();
          sendOpen(subscription);
        }
      }
      subscription.listeners.add(listener);
      listener(subscription.state);
      const joined = subscription;
      return () => {
        joined.listeners.delete(listener);
        if (joined.listeners.size > 0 || subscriptions.get(key) !== joined) return;
        subscriptions.delete(key);
        if (joined.state.status !== "closed" && (transport || connecting)) {
          sendFrame({ id: joined.id, op: "close" });
        }
      };
    },
    getState: (reference) => subscriptions.get(conversationKey(reference))?.state ?? LOADING,
    retry(reference) {
      const subscription = subscriptions.get(conversationKey(reference));
      if (subscription?.state.status !== "error") return;
      // The server forgets a subscription once it reports an error, so the same id opens cleanly.
      setState(subscription, { status: "loading" });
      sendOpen(subscription);
    },
    send(reference, text) {
      const subscription = subscriptions.get(conversationKey(reference));
      const status = subscription?.state.status;
      if (!subscription || (status !== "open" && status !== "notStarted"))
        return Promise.resolve("not_open");
      const seq = nextSeq++;
      const outcome = new Promise<"sent" | ConversationSendFailure>((resolve) =>
        sends.set(seq, resolve),
      );
      sendFrame({ id: subscription.id, op: "send", seq, text });
      return outcome;
    },
    stop(reference) {
      const subscription = subscriptions.get(conversationKey(reference));
      const status = subscription?.state.status;
      if (!subscription || (status !== "open" && status !== "notStarted"))
        return Promise.resolve("not_open");
      const seq = nextSeq++;
      const outcome = new Promise<"stopped" | ConversationStopFailure>((resolve) =>
        stops.set(seq, resolve),
      );
      sendFrame({ id: subscription.id, op: "stop", seq });
      return outcome;
    },
    setConfig(reference, configId, value) {
      const subscription = subscriptions.get(conversationKey(reference));
      const state = subscription?.state;
      const offeredBeforeStart = state?.status === "notStarted" && state.config?.length;
      if (!subscription || (state?.status !== "open" && !offeredBeforeStart))
        return Promise.resolve("not_open");
      const seq = nextSeq++;
      const outcome = new Promise<"set" | ConversationConfigFailure>((resolve) =>
        configs.set(seq, resolve),
      );
      sendFrame({ id: subscription.id, op: "set_config", seq, configId, value });
      return outcome;
    },
    loadOlder(reference) {
      const subscription = subscriptions.get(conversationKey(reference));
      const state = subscription?.state;
      if (!subscription || state?.status !== "open" || state.older !== "available") return;
      // One page at a time: the next waits until this one is in.
      setState(subscription, { ...state, older: "loading" });
      sendFrame({ id: subscription.id, op: "older", seq: nextSeq++ });
    },
    commands(reference) {
      const subscription = subscriptions.get(conversationKey(reference));
      if (subscription?.state.status !== "open" && subscription?.state.status !== "notStarted")
        return Promise.resolve([]);
      const seq = nextSeq++;
      const listed = new Promise<readonly ConversationCommand[]>((resolve) =>
        commandLists.set(seq, resolve),
      );
      sendFrame({ id: subscription.id, op: "commands", seq });
      return listed;
    },
    suggestion(reference) {
      const subscription = subscriptions.get(conversationKey(reference));
      if (subscription?.state.status !== "open") return Promise.resolve(undefined);
      const seq = nextSeq++;
      const read = new Promise<string | undefined>((resolve) => suggestions.set(seq, resolve));
      sendFrame({ id: subscription.id, op: "suggestion", seq });
      return read;
    },
    uploadImage(reference, { type, bytes }, signal) {
      const subscription = subscriptions.get(conversationKey(reference));
      const status = subscription?.state.status;
      if (!subscription || (status !== "open" && status !== "notStarted"))
        return Promise.resolve("not_open");
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_TERMINAL_IMAGE_BYTES)
        return Promise.resolve("invalid");
      if (signal?.aborted) return Promise.resolve("failed");
      const { id } = subscription;
      const seq = nextSeq++;
      const outcome = new Promise<{ path: string } | ConversationImageFailure>((resolve) =>
        images.set(seq, resolve),
      );
      signal?.addEventListener(
        "abort",
        () => {
          const settle = images.get(seq);
          if (!settle) return;
          images.delete(seq);
          settle("failed");
          sendFrame({ id, op: "image_cancel", seq });
        },
        { once: true },
      );
      // shortcut: slices go out back to back with no per-slice receipt; add receipts if Relay needs flow control.
      for (let offset = 0; offset < bytes.byteLength; offset += TERMINAL_IMAGE_CHUNK_BYTES) {
        const last = offset + TERMINAL_IMAGE_CHUNK_BYTES >= bytes.byteLength;
        const data = base64(bytes.subarray(offset, offset + TERMINAL_IMAGE_CHUNK_BYTES));
        sendFrame({
          id,
          op: "image",
          seq,
          type,
          total: bytes.byteLength,
          offset,
          data,
          ...(last && { last }),
        });
      }
      return outcome;
    },
    dispose: () => {
      disposed = true;
      disconnect(undefined);
    },
  };
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  // In pieces, so the argument list stays well under engine limits.
  for (let at = 0; at < bytes.length; at += 0x2000)
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x2000));
  return btoa(binary);
}
