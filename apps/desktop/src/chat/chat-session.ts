import { AGENT_COMMAND_KIND, AGENT_COMMAND_SOURCE } from "@sigo/commands/agent";
import { type Accessor, computed, effect, signal } from "nsh";
import { type ChatRowsVm, type ChatViewVm, SigoChat, type TerminalTargetVm } from "sigo-native";

import type {
  ChatAnswer,
  ChatChoices,
  ChatCommands,
  ChatDetail,
  ChatPhase,
  ChatRefusal,
  ChatRow,
  ChatStatus,
  ChatView,
} from "./chat-state.ts";

/** One agent terminal as Chat shows it, and what a person does there. */
export interface ChatSession {
  /** Oldest first. A row is the same object until it says something else. */
  readonly rows: Accessor<readonly ChatRow[]>;
  readonly view: Accessor<ChatView>;
  readonly retry: () => void;
  readonly loadOlder: () => Promise<void>;
  readonly readDetail: (id: string) => Promise<ChatDetail | null>;
  readonly readCommands: () => Promise<ChatCommands>;
  readonly readChoices: (setting: string) => Promise<ChatChoices>;
  /** Each action resolves with why it did not go in, or null. None is tried again by itself. */
  readonly send: (
    text: string,
    images: readonly string[],
    replaceDraft: boolean,
  ) => Promise<ChatRefusal | null>;
  readonly putImage: (
    mediaType: string,
    bytes: Uint8Array,
  ) => Promise<{ readonly path: string; readonly refusal: ChatRefusal | null }>;
  readonly answer: (
    requestId: string,
    answers: readonly ChatAnswer[],
  ) => Promise<ChatRefusal | null>;
  readonly pressKey: (panelId: string, key: string) => Promise<ChatRefusal | null>;
  readonly pressText: (panelId: string, text: string) => Promise<ChatRefusal | null>;
  readonly stop: () => Promise<ChatRefusal | null>;
  readonly set: (setting: string, choice: string) => Promise<ChatRefusal | null>;
}

const NOTHING_YET: ChatView = {
  connection: "waiting",
  state: null,
  sent: [],
  answeredHere: null,
};

/** The native side did not take the call at all. */
const NOT_DONE: ChatRefusal = {
  code: "unspecified",
  text: "That did not work. Try again.",
  draft: "",
};

/** Keeps `read`'s value, and what draws it, for as long as it says the same. */
export function steady<T>(read: () => T): Accessor<T> {
  return computed<T>(() => read(), { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
}

type PhaseValue<Name> = Extract<ChatPhase, { readonly case: Name }>["value"];

/** The value of the phase `name` while it is the current one. */
export function phaseOf<Name extends ChatPhase["case"]>(
  status: Accessor<ChatStatus | null>,
  name: Name,
): Accessor<PhaseValue<Name> | null> {
  return steady<PhaseValue<Name> | null>(() => {
    const phase = status()?.phase;
    return phase?.case === name ? (phase.value as PhaseValue<Name>) : null;
  });
}

interface OpenChat {
  readonly id: string;
  readonly terminalId: string;
  readonly rowsChanged: Accessor<number>;
  readonly view: Accessor<ChatViewVm>;
}

/** Rows and the revision of each, oldest first. */
export interface KeptRows {
  readonly revisions: readonly number[];
  readonly rows: readonly ChatRow[];
}

const NO_ROWS: KeptRows = { revisions: [], rows: [] };

/**
 * The rows as `read` has them now. It writes out only those after the last revision in `before`;
 * every other row is the same object as there, so what draws it stays too.
 */
export function takeRows(before: KeptRows, read: (since: number) => ChatRowsVm): KeptRows {
  const since = before.revisions.reduce((last, revision) => Math.max(last, revision), 0);
  const { revisions, changed } = read(since);
  let next = 0;
  let from = 0;
  const rows = revisions.map((revision) => {
    // NSH publishes every Option as a value or null. Its declaration also allows
    // omitted fields for inputs, which a native output never contains.
    if (revision > since) return changed[next++] as ChatRow;
    // Rows that stay mostly keep their order, so the first look finds one. A Map takes 6 ms for
    // 1000 rows here.
    const ahead = before.revisions.indexOf(revision, from);
    const at = ahead < 0 ? before.revisions.indexOf(revision) : ahead;
    from = at + 1;
    return before.rows[at] as ChatRow;
  });
  return { revisions, rows };
}

/** The Chat of `terminal`, followed only while `active`. What it last showed stays meanwhile. */
export function createChatSession(
  paneId: string,
  terminal: Accessor<TerminalTargetVm>,
  active: Accessor<boolean>,
): ChatSession {
  const open = signal<OpenChat | undefined>(undefined);
  const shown = computed(() => {
    const chat = open();
    return chat?.terminalId === terminal().terminalId ? chat : undefined;
  });

  effect(() => {
    const { environmentId, coreId, terminalId } = terminal();
    if (!active() || terminalId === "") return;
    let id: string;
    try {
      id = SigoChat.open(paneId, environmentId, coreId, terminalId);
    } catch {
      // The app is closing, or a fixture runs without its native side.
      return;
    }
    let closed = false;
    void Promise.all([SigoChat.rowsChanged(id), SigoChat.view(id)]).then(
      ([rowsChanged, view]) => {
        if (!closed) open.set({ id, terminalId, rowsChanged, view });
      },
      // Closed before it was read.
      () => undefined,
    );
    return () => {
      closed = true;
      SigoChat.close(id);
    };
  });

  let kept = NO_ROWS;
  let keptOf = "";
  const rows = computed<readonly ChatRow[]>(() => {
    const chat = shown();
    if (chat?.terminalId !== keptOf) {
      kept = NO_ROWS;
      keptOf = chat?.terminalId ?? "";
    }
    if (chat) {
      chat.rowsChanged();
      try {
        kept = takeRows(kept, (since) => SigoChat.readRows(chat.id, since));
      } catch {
        // The view closed meanwhile: what it last showed stays.
      }
    }
    return kept.rows;
  });
  const view = computed<ChatView>(() => (shown()?.view() as ChatView | undefined) ?? NOTHING_YET);

  return { rows, view, ...chatCalls(() => shown()?.id) };
}

/** What can be asked of the view that is open. */
export function chatCalls(open: Accessor<string | undefined>): Omit<ChatSession, "rows" | "view"> {
  /** Reads the message that the call answers with. */
  const call = async <T>(run: (viewId: string) => Promise<T>): Promise<T> => {
    const id = open();
    if (id === undefined) throw new Error("This chat is closed");
    return run(id);
  };
  const act = (run: (viewId: string) => Promise<ChatRefusal | null>) =>
    call(run).catch(() => NOT_DONE);

  return {
    retry: () => {
      const id = open();
      if (id !== undefined) SigoChat.retry(id);
    },
    loadOlder: async () => {
      const id = open();
      if (id !== undefined) await SigoChat.loadOlder(id);
    },
    readDetail: (id) => call((viewId) => SigoChat.readDetail(viewId, id)),
    readCommands: async () => {
      const result = await call((viewId) => SigoChat.readCommands(viewId));
      return {
        commands: result.commands.map((command) => ({
          ...command,
          kind: command.kind === "unspecified" ? 0 : AGENT_COMMAND_KIND[command.kind],
          source: command.source === "unspecified" ? 0 : AGENT_COMMAND_SOURCE[command.source],
        })),
        problem: result.problem ?? null,
      };
    },
    readChoices: async (setting) => {
      const result = await call((viewId) => SigoChat.readChoices(viewId, setting));
      return { ...result, refusal: result.refusal ?? null };
    },
    send: (text, images, replaceDraft) =>
      act((viewId) => SigoChat.send(viewId, text, [...images], replaceDraft)),
    putImage: async (mediaType, bytes) => {
      const result = await call((viewId) => SigoChat.putImage(viewId, mediaType, bytes));
      return { ...result, refusal: result.refusal ?? null };
    },
    answer: (requestId, answers) =>
      act((viewId) =>
        SigoChat.answer(
          viewId,
          requestId,
          answers.map((answer) => ({ ...answer, optionIds: [...answer.optionIds] })),
        ),
      ),
    pressKey: (panelId, key) => act((viewId) => SigoChat.pressKey(viewId, panelId, key)),
    pressText: (panelId, text) => act((viewId) => SigoChat.pressText(viewId, panelId, text)),
    stop: () => act((viewId) => SigoChat.stop(viewId)),
    set: (setting, choice) => act((viewId) => SigoChat.set(viewId, setting, choice)),
  };
}
