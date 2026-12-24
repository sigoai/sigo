import {
  MAX_TERMINAL_IMAGE_BYTES,
  TERMINAL_IMAGE_CHUNK_BYTES,
  type TerminalReference,
} from "@sigo/terminals/contract";

import {
  answerKeysSchema,
  type ConversationAnswerFailure,
  type ConversationCommand,
  type ConversationConfigFailure,
  type ConversationImageFailure,
  type ConversationStopFailure,
  type ConversationsEndReason,
} from "../contract.ts";
import { conversationDisplaySnapshotSchema } from "../offline-display.ts";
import { createConversationSends } from "./conversation-sends.ts";
import { openConversationsChannel } from "./conversations-channel.ts";
import { createConversationReceiver } from "./conversations-client-receive.ts";
import {
  conversationKey,
  LOADING,
  type Subscription,
  type ConversationState,
  type ConversationsClient,
  type ConversationsChannel,
  type ConversationsChannelEvents,
  type ConversationsChannelRequest,
  type ConversationsClientOptions,
  type ConversationsStoreOptions,
} from "./conversations-client-types.ts";
export { SEND_CONFIRM_MS } from "./conversation-sends.ts";
export * from "./conversations-client-types.ts";

/** Chat client for one Environment, over its `ConversationsService/Channel` stream. */
export function createConversationsClient(
  options: ConversationsClientOptions,
): ConversationsClient {
  return createConversationsStore(
    (events) => openConversationsChannel(options.rpc, events),
    options,
  );
}

/** The client's subscriptions and reconnects over any way to open its channel. */
export function createConversationsStore(
  openChannel: (events: ConversationsChannelEvents) => ConversationsChannel,
  options: ConversationsStoreOptions = {},
): ConversationsClient {
  const reconnectBaseMs = options.reconnectBaseDelayMs ?? 300;
  const reconnectMaxMs = options.reconnectMaxDelayMs ?? 5_000;
  const closeDelayMs = options.closeDelayMs ?? 60_000;
  const subscriptions = new Map<string, Subscription>();
  let nextId = 1;
  let channel: ConversationsChannel | undefined;
  /** Increments per connection attempt, so late events from an abandoned channel are ignored. */
  let connection = 0;
  let disposed = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let nextSeq = 1;
  const sends = createConversationSends();
  const stops = new Map<number, (outcome: "stopped" | ConversationStopFailure) => void>();
  const answers = new Map<number, (outcome: "sent" | ConversationAnswerFailure) => void>();
  const configs = new Map<number, (outcome: "set" | ConversationConfigFailure) => void>();
  const images = new Map<number, (outcome: { path: string } | ConversationImageFailure) => void>();
  const commandLists = new Map<number, (commands: readonly ConversationCommand[]) => void>();
  const suggestions = new Map<number, (text: string | undefined) => void>();

  const setState = (subscription: Subscription, state: ConversationState): void => {
    delete subscription.opening;
    subscription.state = state;
    // Without a channel this is the state from before the drop, which says nothing new.
    if (channel) sends.review(subscription);
    for (const listener of subscription.listeners) listener(state);
  };
  const sendFrame = (frame: ConversationsChannelRequest): void => channel?.send(frame);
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
    const closing = channel;
    channel = undefined;
    connection += 1;
    closing?.close();
    // A send in flight may or may not have reached the terminal: the reopened transcript tells, nothing is replayed.
    if (final || disposed) sends.abandon();
    else sends.dropped();
    for (const settle of stops.values()) settle("unknown");
    stops.clear();
    for (const settle of answers.values()) settle("unknown");
    answers.clear();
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
      const { state } = subscription;
      // What was read stays on screen; the reopened conversation joins it or replaces it.
      if (state.status !== "open") setState(subscription, { status: "loading" });
      else if (!state.offline)
        setState(subscription, {
          ...state,
          ...(state.older && { older: "available" }),
          offline: true,
        });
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
    if (channel) return;
    const attempt = ++connection;
    const current = (): boolean => attempt === connection;
    channel = openChannel({
      message: (response) => {
        if (!current()) return;
        // An answer proves the channel works; opening alone does not.
        reconnectAttempt = 0;
        receive(response);
      },
      close: () => {
        if (current()) disconnect(undefined);
      },
    });
  };

  const requestOlder = ({ id }: Subscription): void =>
    sendFrame({ id, op: "older", seq: nextSeq++ });

  const receive = createConversationReceiver({
    onEnd: options.onEnd,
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
    requestOlder,
  });

  /** The subscription while a channel can carry its requests; nothing is sent until it opened again after a drop. */
  const reachable = (reference: TerminalReference): Subscription | undefined => {
    const subscription = subscriptions.get(conversationKey(reference));
    const offline = subscription?.state.status === "open" && subscription.state.offline;
    return channel && !offline ? subscription : undefined;
  };

  /** Ends a subscription nobody watches, but not while a message of it waits for the agent's turn to end. */
  const closeLater = (subscription: Subscription): void => {
    const key = conversationKey(subscription.reference);
    subscription.closeTimer = setTimeout(() => {
      delete subscription.closeTimer;
      if (subscription.listeners.size > 0 || subscriptions.get(key) !== subscription) return;
      if (sends.waits(subscription)) return closeLater(subscription);
      subscriptions.delete(key);
      sends.abandon(subscription);
      if (subscription.state.status !== "closed") sendFrame({ id: subscription.id, op: "close" });
    }, closeDelayMs);
  };

  return {
    watch(reference, listener, display) {
      const key = conversationKey(reference);
      let subscription = subscriptions.get(key);
      if (subscription?.state.status === "closed") subscription = undefined;
      clearTimeout(subscription?.closeTimer);
      if (subscription) delete subscription.closeTimer;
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
        // Switching tabs or views unmounts the pane; coming back within the delay reuses the open conversation
        // instead of loading the transcript again. Host daemon keeps tailing it until then.
        closeLater(joined);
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
    send(reference, text, sendOptions) {
      const subscription = reachable(reference);
      const status = subscription?.state.status;
      if (!subscription || (status !== "open" && status !== "notStarted"))
        return Promise.resolve("not_open");
      const seq = nextSeq++;
      const outcome = sends.add(seq, subscription, text, sendOptions?.onUnanswered);
      sendFrame({
        id: subscription.id,
        op: "send",
        seq,
        text,
        ...(sendOptions?.replaceDraft && { replaceDraft: true }),
      });
      return outcome;
    },
    agentWorking(reference, working) {
      const key = conversationKey(reference);
      sends.setWorking(channel && subscriptions.get(key), key, working ?? false);
    },
    stop(reference) {
      const subscription = reachable(reference);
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
    answer(reference, entry, keys) {
      const subscription = reachable(reference);
      if (subscription?.state.status !== "open") return Promise.resolve("not_open");
      // A key this client does not know would break the channel (a known op that fails its schema): nothing is sent.
      const named = answerKeysSchema.safeParse(keys);
      if (!named.success) return Promise.resolve("unavailable");
      const seq = nextSeq++;
      const outcome = new Promise<"sent" | ConversationAnswerFailure>((resolve) =>
        answers.set(seq, resolve),
      );
      sendFrame({ id: subscription.id, op: "answer", seq, entry, keys: named.data });
      return outcome;
    },
    setConfig(reference, configId, value) {
      const subscription = reachable(reference);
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
      const subscription = reachable(reference);
      const state = subscription?.state;
      if (!subscription || state?.status !== "open" || state.older !== "available") return;
      // One page at a time: the next waits until this one is in.
      setState(subscription, { ...state, older: "loading" });
      requestOlder(subscription);
    },
    commands(reference) {
      const subscription = reachable(reference);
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
      const subscription = reachable(reference);
      if (subscription?.state.status !== "open") return Promise.resolve(undefined);
      const seq = nextSeq++;
      const read = new Promise<string | undefined>((resolve) => suggestions.set(seq, resolve));
      sendFrame({ id: subscription.id, op: "suggestion", seq });
      return read;
    },
    uploadImage(reference, { type, bytes }, signal) {
      const subscription = reachable(reference);
      const status = subscription?.state.status;
      if (!subscription || (status !== "open" && status !== "notStarted"))
        return Promise.resolve("not_open");
      if (bytes.byteLength === 0 || bytes.byteLength > MAX_TERMINAL_IMAGE_BYTES)
        return Promise.resolve("invalid");
      if (signal?.aborted) return Promise.resolve("failed");
      const { id } = subscription;
      const seq = nextSeq++;
      const outcome = new Promise<{ path: string } | ConversationImageFailure>((resolve) =>
        images.set(seq, (saved) => {
          if (typeof saved !== "string") sends.imageSaved(saved.path);
          resolve(saved);
        }),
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
        // A copy, so the caller may reuse its buffer before the slice is sent.
        const data = bytes.slice(offset, offset + TERMINAL_IMAGE_CHUNK_BYTES);
        sendFrame({
          id,
          op: "image",
          seq,
          type,
          total: bytes.byteLength,
          offset,
          data,
          ...(last && { last: true as const }),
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
