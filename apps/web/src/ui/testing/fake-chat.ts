import { createChatClient, type ChatTerminal } from "@sigo/conversations/client";
import type { ChatDetail, ChatRow, ChatStatus } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";

/** A message as plain parts, also inside a oneof; the fake client completes it. */
type Plain<T> = T extends readonly (infer Item)[]
  ? readonly Plain<Item>[]
  : T extends { readonly case: string; readonly value: infer Value }
    ? { readonly case: T["case"]; readonly value: Plain<Value> }
    : T extends object
      ? { readonly [K in Exclude<keyof T, "$typeName" | "$unknown">]?: Plain<T[K]> | undefined }
      : T;

export type FakeStatus = Plain<ChatStatus>;
export type FakeRow = Plain<ChatRow>;
export type FakeDetail = Plain<ChatDetail>;

export interface FakeChatScript {
  readonly rows?: readonly FakeRow[];
  readonly status?: FakeStatus;
  readonly older?: boolean;
  readonly mayType?: boolean;
  /** What each row or step opens to, by id. */
  readonly details?: Readonly<Record<string, FakeDetail>>;
  /** Replies to the other calls by method name; one that is missing replies with an empty message, which is success. */
  readonly replies?: Readonly<Record<string, (input: never) => unknown>>;
  /** The computer never answers. */
  readonly silent?: boolean;
}

/** A terminal's Chat on a scripted `sigo.chat.v1.ChatService`. */
export function fakeChat(script: FakeChatScript = {}): {
  readonly chat: ChatTerminal;
  /** Every call but the reads of the stream, in order. */
  readonly calls: readonly { readonly method: string; readonly input: unknown }[];
  /** The computer sends the whole state again, with these parts changed. */
  readonly change: (next: Partial<FakeChatScript>) => void;
} {
  const calls: { method: string; input: unknown }[] = [];
  let current = script;
  let wake: (() => void) | undefined;
  const rpc = createFakeRpcClient(
    ({ method, input }) => {
      calls.push({ method, input });
      const reply = current.replies?.[method];
      if (reply) return reply(input as never);
      if (method === "ReadDetail")
        return { detail: current.details?.[(input as { id: string }).id] ?? {} };
      return {};
    },
    async function* watch({ signal }) {
      signal?.addEventListener("abort", () => wake?.(), { once: true });
      for (;;) {
        if (signal?.aborted) return;
        const shown = current;
        if (!shown.silent) {
          const value = {
            agent: "claude-code",
            agentName: "Claude Code",
            conversation: "c1",
            rows: shown.rows ?? [],
            older: shown.older ?? false,
            status: shown.status ?? { phase: { case: "idle", value: {} } },
            mayType: shown.mayType ?? true,
          };
          yield { now: Date.now(), update: { case: "full", value } };
        }
        if (shown === current) await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  );
  const client = createChatClient({
    rpc,
    computer: () => "MacBook Pro",
    onAccessLost: () => undefined,
  });
  return {
    chat: client.terminal({ environmentId: "mac", coreId: "core", terminalId: "t1" }),
    calls,
    change(next) {
      current = { ...current, ...next };
      wake?.();
    },
  };
}
