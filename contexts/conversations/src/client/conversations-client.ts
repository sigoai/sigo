import { MAX_TERMINAL_IMAGE_BYTES, TERMINAL_IMAGE_CHUNK_BYTES } from "@sigo/terminals/contract";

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
import { createConversationReceiver } from "./conversations-client-receive.ts";
import {
  conversationKey,
  encoder,
  LOADING,
  type ConversationSendOutcome,
  type Subscription,
  type ConversationState,
  type ConversationsClient,
  type ConversationsClientOptions,
  type ConversationsTransport,
  type ConversationsTransportEvents,
} from "./conversations-client-types.ts";
export * from "./conversations-client-types.ts";

const setState = (subscription: Subscription, state: ConversationState): void => {
  delete subscription.opening;
  subscription.state = state;
  for (const listener of subscription.listeners) listener(state);
};

export function createConversationsClient(
  options: ConversationsClientOptions,
): ConversationsClient {
  const reconnectBaseMs = options.reconnectBaseDelayMs ?? 300;
  const reconnectMaxMs = options.reconnectMaxDelayMs ?? 5_000;
  const closeDelayMs = options.closeDelayMs ?? 60_000;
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
  const sends = new Map<number, (outcome: ConversationSendOutcome) => void>();
  const stops = new Map<number, (outcome: "stopped" | ConversationStopFailure) => void>();
  const answers = new Map<number, (outcome: "sent" | ConversationAnswerFailure) => void>();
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
  });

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
        joined.closeTimer = setTimeout(() => {
          delete joined.closeTimer;
          if (joined.listeners.size > 0 || subscriptions.get(key) !== joined) return;
          subscriptions.delete(key);
          if (joined.state.status !== "closed" && (transport || connecting)) {
            sendFrame({ id: joined.id, op: "close" });
          }
        }, closeDelayMs);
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
      const subscription = subscriptions.get(conversationKey(reference));
      const status = subscription?.state.status;
      if (!subscription || (status !== "open" && status !== "notStarted"))
        return Promise.resolve("not_open");
      const seq = nextSeq++;
      const outcome = new Promise<ConversationSendOutcome>((resolve) => sends.set(seq, resolve));
      sendFrame({
        id: subscription.id,
        op: "send",
        seq,
        text,
        ...(sendOptions?.replaceDraft && { replaceDraft: true }),
      });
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
    answer(reference, entry, keys) {
      const subscription = subscriptions.get(conversationKey(reference));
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
