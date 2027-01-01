import type { AgentCommandList } from "@sigo/commands/agent";
import {
  ChatCommandsProblemReason,
  ChatRefusalCode,
  ChatRefusalSchema,
  ChatService,
  createProto,
  createTraceId,
  isDaemonRpcError,
  StatusCode,
  type ChatChoice,
  type ChatCommand,
  type ChatDetail,
  type ChatRefusal,
  type DaemonRpcClient,
  type TerminalRef,
} from "@sigo/daemon-protocol";
import { createStore, type StoreApi } from "@sigo/state";

import { applyChatUpdate, prependOlderRows, type ChatState } from "./chat-state.ts";

export type ChatTerminalRef = Pick<TerminalRef, "environmentId" | "coreId" | "terminalId">;

/** A message this device sent, shown until the conversation has it. */
export interface ChatSent {
  readonly id: string;
  readonly text: string;
  readonly images: readonly string[];
  readonly at: number;
}

/**
 * Whether the agent began to work after this message: it then stands above the line of what runs
 * now, because its row can come late. One sent during a turn waits below.
 */
export function startsWork({ at }: ChatSent, since: number | undefined, clock: number): boolean {
  return since === undefined || at + clock <= since;
}

/**
 * - `idle`: nobody watches.
 * - `waiting`: connecting, or connecting again; rows from before still show.
 * - `live`: updates arrive.
 * - `failed`: the computer answered with an error; it is tried again, sooner with `retry`.
 * - `ended`: this device lost access.
 */
export type ChatConnection = "idle" | "waiting" | "live" | "failed" | "ended";

export interface ChatSnapshot {
  readonly connection: ChatConnection;
  readonly state: ChatState | undefined;
  readonly sent: readonly ChatSent[];
  /** The request this device answered last: its card leaves at once, and it is not `answered` by somebody else. */
  readonly answeredHere: string | undefined;
  /** Why the last message from this device did not go in, also for a view that opens later. */
  readonly notSent?: ChatRefusal | undefined;
}

/** Text that comes back goes ahead of what was typed since, on its own line. */
export function withTextBack(current: string, text: string): string {
  return current && text ? `${text}\n${current}` : text || current;
}

export interface ChatMessage {
  readonly text: string;
  readonly images?: readonly string[] | undefined;
  readonly replaceDraft?: boolean | undefined;
}

export interface ChatAnswer {
  readonly questionId: string;
  readonly optionIds?: readonly string[] | undefined;
  /** The person's own words. */
  readonly text?: string | undefined;
}

/** What reading the `/` list of a terminal came to. */
export type ChatCommandList = AgentCommandList<ChatCommand>;

export interface ChatTerminalOptions {
  readonly rpc: DaemonRpcClient;
  /** The computer's name, for a message that says it did not reply. */
  readonly computer: () => string;
  readonly onAccessLost: () => void;
}

const RETRY_MS = [500, 1000, 2000, 4000, 8000] as const;
const CALL_DEADLINE_MS = 20_000;
/** How far back a message is looked for whose reply was lost: the agent may have written after it already. */
export const SENT_ROWS = 30;
/** How long a message whose reply was lost may take to show up in the conversation once updates arrive again. */
const ARRIVES_MS = 10_000;

/** What reads the details of rows, of an open conversation or a past one. */
export type ChatDetails = Pick<ChatTerminal, "readDetail">;

/** One terminal's Chat view on this device. All who show it share one stream, open while anybody watches. */
export class ChatTerminal {
  readonly store: StoreApi<ChatSnapshot> = createStore<ChatSnapshot>(() => ({
    connection: "idle",
    state: undefined,
    sent: [],
    answeredHere: undefined,
  }));
  readonly #options: ChatTerminalOptions;
  readonly #ref: ChatTerminalRef;
  readonly #watchers = new Set<{ readonly rows: number }>();
  #stream: { readonly rows: number; readonly controller: AbortController } | undefined;
  #older: Promise<void> | undefined;
  #retryNow: (() => void) | undefined;

  constructor(ref: ChatTerminalRef, options: ChatTerminalOptions) {
    this.#ref = ref;
    this.#options = options;
  }

  get watched(): boolean {
    return this.#watchers.size > 0;
  }

  /** Somebody looks at the conversation itself, not only at its status. */
  get shown(): boolean {
    return [...this.#watchers].some(({ rows }) => rows > 0);
  }

  /** Watches with the newest `rows` rows, or only the status with 0, until the returned function is called. */
  watch(rows: number): () => void {
    const watcher = { rows };
    this.#watchers.add(watcher);
    this.#follow();
    return () => {
      this.#watchers.delete(watcher);
      // A view that is drawn again unwatches and watches in one go, which keeps the stream.
      queueMicrotask(() => {
        if (this.#watchers.size === 0) this.#stop();
      });
    };
  }

  /** Tries a failed connection again without waiting. */
  readonly retry = (): void => this.#retryNow?.();

  dispose(): void {
    this.#watchers.clear();
    this.#stop();
  }

  readonly loadOlder = (): Promise<void> => {
    this.#older ??= this.#loadOlder().finally(() => {
      this.#older = undefined;
    });
    return this.#older;
  };

  async readDetail(id: string, signal?: AbortSignal): Promise<ChatDetail | undefined> {
    const conversation = this.#snapshot.state?.conversation ?? "";
    const { detail } = await this.#options.rpc.unary(
      ChatService.method.readDetail,
      { terminal: this.#ref, conversation, id },
      { deadlineMs: CALL_DEADLINE_MS, ...(signal && { signal }) },
    );
    return detail;
  }

  /** Never rejects: typing goes on without a list. */
  async readCommands(): Promise<ChatCommandList> {
    try {
      const { commands, problem } = await this.#options.rpc.unary(
        ChatService.method.readCommands,
        { terminal: this.#ref },
        { deadlineMs: CALL_DEADLINE_MS },
      );
      if (!problem) return { status: "listed", commands };
      return problem.reason === ChatCommandsProblemReason.UNSUPPORTED
        ? { status: "unsupported" }
        : { status: "failed", reason: problem.text };
    } catch {
      return { status: "failed", reason: this.#noReply("").text };
    }
  }

  async readChoices(setting: string): Promise<{
    readonly choices: readonly ChatChoice[];
    readonly moreCommand: string;
    readonly refusal: ChatRefusal | undefined;
  }> {
    try {
      const { choices, moreCommand, refusal } = await this.#options.rpc.unary(
        ChatService.method.readChoices,
        { terminal: this.#ref, setting },
        { deadlineMs: CALL_DEADLINE_MS },
      );
      return { choices, moreCommand, refusal };
    } catch {
      return { choices: [], moreCommand: "", refusal: this.#noReply("") };
    }
  }

  /** Shows the message at once; resolves with why it did not go in. It is never sent again by itself. */
  async send({
    text,
    images = [],
    replaceDraft = false,
  }: ChatMessage): Promise<ChatRefusal | undefined> {
    const sent: ChatSent = { id: createTraceId(), text, images, at: Date.now() };
    this.#set({ sent: [...this.#snapshot.sent, sent], notSent: undefined });
    // Whoever sent it may leave. Without a stream nobody could tell whether a message without a reply arrived.
    const unwatch = this.watch(SENT_ROWS);
    const refusal = await this.#deliver(sent, replaceDraft).finally(unwatch);
    if (refusal) this.setNotSent(refusal);
    return refusal;
  }

  /** Keeps why a message is still in its field, or forgets it. */
  setNotSent(notSent: ChatRefusal | undefined): void {
    this.#set({ notSent });
  }

  async #deliver(sent: ChatSent, replaceDraft: boolean): Promise<ChatRefusal | undefined> {
    const { text, images } = sent;
    let replied = false;
    const refusal = await this.#act("Not sent.", async (deadline) => {
      const response = await this.#options.rpc.unary(
        ChatService.method.send,
        { terminal: this.#ref, sendId: sent.id, text, images: [...images], replaceDraft },
        deadline,
      );
      replied = true;
      return response.refusal;
    });
    // Only the reply may be lost. Giving the words back then would have them sent twice.
    if (!replied && (await this.#arrives(sent.id))) return undefined;
    // A command may leave no row; what it opened is in the status.
    if (refusal || text.startsWith("/")) this.#dropSent((other) => other.id === sent.id);
    return refusal;
  }

  /** The path of the saved image, for `send`. */
  async putImage(
    data: Uint8Array,
    mediaType: string,
    signal?: AbortSignal,
  ): Promise<{ readonly path: string } | { readonly refusal: ChatRefusal }> {
    let path = "";
    const refusal = await this.#act("The image did not upload.", async () => {
      const response = await this.#options.rpc.unary(
        ChatService.method.putImage,
        { terminal: this.#ref, data, mediaType },
        { ...(signal && { signal }) },
      );
      path = response.path;
      return response.refusal;
    });
    return refusal ? { refusal } : { path };
  }

  /** Answers every question of a request together. The card leaves at once and comes back when it did not go in. */
  async answer(
    requestId: string,
    answers: readonly ChatAnswer[],
  ): Promise<ChatRefusal | undefined> {
    this.#set({ answeredHere: requestId });
    const refusal = await this.#act("Not sent.", async (deadline) => {
      const response = await this.#options.rpc.unary(
        ChatService.method.answer,
        {
          terminal: this.#ref,
          requestId,
          answers: answers.map(({ questionId, optionIds = [], text = "" }) => ({
            questionId,
            optionIds: [...optionIds],
            text,
          })),
        },
        deadline,
      );
      return response.refusal;
    });
    if (refusal && this.#snapshot.answeredHere === requestId)
      this.#set({ answeredHere: undefined });
    return refusal;
  }

  press(
    panelId: string,
    input: { key: string } | { text: string },
  ): Promise<ChatRefusal | undefined> {
    return this.#act("Not sent.", async (deadline) => {
      const response = await this.#options.rpc.unary(
        ChatService.method.press,
        {
          terminal: this.#ref,
          panelId,
          input:
            "key" in input
              ? { case: "key", value: input.key }
              : { case: "text", value: input.text },
        },
        deadline,
      );
      return response.refusal;
    });
  }

  stop(): Promise<ChatRefusal | undefined> {
    return this.#act("Not stopped.", async (deadline) => {
      const response = await this.#options.rpc.unary(
        ChatService.method.stop,
        { terminal: this.#ref },
        deadline,
      );
      return response.refusal;
    });
  }

  set(setting: string, choice: string): Promise<ChatRefusal | undefined> {
    return this.#act("Not changed.", async (deadline) => {
      const response = await this.#options.rpc.unary(
        ChatService.method.set,
        { terminal: this.#ref, setting, choice },
        deadline,
      );
      return response.refusal;
    });
  }

  async #act(
    failed: string,
    call: (options: { readonly deadlineMs: number }) => Promise<ChatRefusal | undefined>,
  ): Promise<ChatRefusal | undefined> {
    try {
      return await call({ deadlineMs: CALL_DEADLINE_MS });
    } catch {
      return this.#noReply(failed);
    }
  }

  /** Whether the conversation shows the message after all. Nobody can tell before the connection is back. */
  #arrives(id: string): Promise<boolean> {
    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const here = () => this.#snapshot.sent.every((sent) => sent.id !== id);
      const done = () => {
        clearTimeout(timer);
        unsubscribe();
        resolve(here());
      };
      const look = () => {
        const { connection } = this.#snapshot;
        if (here() || !["waiting", "live", "failed"].includes(connection)) return done();
        if (connection === "live") {
          timer ??= setTimeout(done, ARRIVES_MS);
          return;
        }
        clearTimeout(timer);
        timer = undefined;
      };
      const unsubscribe = this.store.subscribe(look);
      look();
    });
  }

  #noReply(failed: string): ChatRefusal {
    return createProto(ChatRefusalSchema, {
      code: ChatRefusalCode.NOT_CONFIRMED,
      text: `${failed} ${this.#options.computer()} did not reply.`.trim(),
    });
  }

  async #loadOlder(): Promise<void> {
    const { state } = this.#snapshot;
    const before = state?.rows[0]?.id;
    if (!state?.older || before === undefined) return;
    const response = await this.#options.rpc.unary(
      ChatService.method.readOlder,
      {
        terminal: this.#ref,
        conversation: state.conversation,
        before,
        rows: Math.max(30, ...[...this.#watchers].map(({ rows }) => rows)),
      },
      { deadlineMs: CALL_DEADLINE_MS },
    );
    const now = this.#snapshot.state;
    if (now?.conversation === state.conversation && now.rows[0]?.id === before)
      this.#set({ state: prependOlderRows(now, response) });
  }

  /** Opens the stream, or opens it again when somebody wants more rows than it brings. */
  #follow(): void {
    const rows = Math.max(0, ...[...this.#watchers].map((watcher) => watcher.rows));
    if (this.#stream && this.#stream.rows >= rows) return;
    this.#stream?.controller.abort();
    const controller = new AbortController();
    this.#stream = { rows, controller };
    if (this.#snapshot.connection !== "live") this.#set({ connection: "waiting" });
    void this.#run(rows, controller.signal);
  }

  #stop(): void {
    this.#stream?.controller.abort();
    this.#stream = undefined;
    const { connection } = this.#snapshot;
    if (connection !== "ended" && connection !== "idle") this.#set({ connection: "idle" });
  }

  async #run(rows: number, signal: AbortSignal): Promise<void> {
    for (let failures = 0; !signal.aborted;) {
      let connection: ChatConnection = "waiting";
      try {
        const updates = this.#options.rpc.serverStream(
          ChatService.method.watch,
          { terminal: this.#ref, rows },
          { signal },
        );
        for await (const update of updates) {
          if (signal.aborted) return;
          failures = 0;
          this.#receive(applyChatUpdate(this.#snapshot.state, update, Date.now(), rows === 0));
        }
      } catch (error) {
        if (signal.aborted) return;
        if (accessLost(error)) {
          this.#set({ connection: "ended" });
          this.#options.onAccessLost();
          return;
        }
        if (isDaemonRpcError(error) && error.status !== StatusCode.UNAVAILABLE)
          connection = "failed";
      }
      if (signal.aborted) return;
      this.#set({ connection });
      await this.#pause(RETRY_MS[Math.min(failures, RETRY_MS.length - 1)] ?? 8000, signal);
      failures += 1;
    }
  }

  #pause(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        this.#retryNow = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done, { once: true });
      this.#retryNow = done;
    });
  }

  #receive(state: ChatState | undefined): void {
    this.#set({ connection: "live", state });
    if (!state || this.#snapshot.sent.length === 0) return;
    const arrived = new Set(state.status.queued.map(({ sendId }) => sendId));
    for (const { kind } of state.rows) if (kind.case === "you") arrived.add(kind.value.sendId);
    this.#dropSent(({ id }) => arrived.has(id));
  }

  #dropSent(gone: (sent: ChatSent) => boolean): void {
    const sent = this.#snapshot.sent.filter((message) => !gone(message));
    if (sent.length !== this.#snapshot.sent.length) this.#set({ sent });
  }

  get #snapshot(): ChatSnapshot {
    return this.store.getState();
  }

  #set(change: Partial<ChatSnapshot>): void {
    this.store.setState(change);
  }
}

function accessLost(error: unknown): boolean {
  return (
    isDaemonRpcError(error) &&
    (error.status === StatusCode.UNAUTHENTICATED || error.status === StatusCode.PERMISSION_DENIED)
  );
}
