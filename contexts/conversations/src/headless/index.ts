import type { ChatDetail } from "@sigo/daemon-protocol";
import { useStore } from "@sigo/state/react";
import { useEffect, useState } from "react";

import type { ChatDetails, ChatSnapshot, ChatTerminal } from "../client/chat-terminal.ts";

export { useChatCommandMenu, type ChatCommandMenu } from "./use-chat-command-menu.ts";

const NOTHING: ChatSnapshot = {
  connection: "idle",
  state: undefined,
  sent: [],
  answeredHere: undefined,
};
const noChat = {
  subscribe: () => () => undefined,
  getState: () => NOTHING,
  getInitialState: () => NOTHING,
};

/**
 * A terminal's Chat view, live while `rows` is set: how many of the newest rows to bring, or 0 for the status alone.
 * Leave it undefined while nobody can see the view.
 */
export function useChat(chat: ChatTerminal | undefined, rows: number | undefined): ChatSnapshot {
  useEffect(() => (chat && rows !== undefined ? chat.watch(rows) : undefined), [chat, rows]);
  return useStore(chat?.store ?? noChat, (snapshot: ChatSnapshot) => snapshot);
}

export interface ChatDetailState {
  /** What it opened to last; it stays while a newer one is read. */
  readonly detail: ChatDetail | undefined;
  readonly failed: boolean;
  readonly retry: () => void;
}

/**
 * What a row or step opens to, read when it opens and again whenever `version` changes; pass the row, which is another
 * object after each change.
 */
export function useChatDetail(
  chat: ChatDetails | undefined,
  id: string,
  version: unknown,
): ChatDetailState {
  const [read, setRead] = useState<{ id: string; detail?: ChatDetail; failed: boolean }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!chat) return undefined;
    const controller = new AbortController();
    chat.readDetail(id, controller.signal).then(
      (detail) => {
        if (!controller.signal.aborted) setRead({ id, failed: false, ...(detail && { detail }) });
      },
      () => {
        if (controller.signal.aborted) return;
        setRead((before) => ({ ...(before?.id === id && before), id, failed: true }));
      },
    );
    return () => controller.abort();
  }, [chat, id, version, attempt]);
  const current = read?.id === id ? read : undefined;
  return {
    detail: current?.detail,
    failed: current?.failed ?? false,
    retry: () => setAttempt((before) => before + 1),
  };
}

/** Milliseconds since a time on the computer, counted here once a second. `clock` is the Chat state's. */
export function useElapsed(since: number, clock: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return since === 0 ? 0 : Math.max(0, now + clock - since);
}
