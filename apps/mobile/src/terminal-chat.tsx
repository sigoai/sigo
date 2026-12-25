import { CHAT_AGENTS, missingChatSource } from "@sigo/conversations/contract";
import {
  CHAT_ANSWER_FAILURE_COPY,
  CHAT_IMAGE_FAILURE_COPY,
  CHAT_STOP_FAILURE_COPY,
  chatAgentName,
  chatAnswerKeys,
  chatAsked,
  chatPrompt,
  chatPromptKeys,
  chatViewStatus,
  promptIdentity,
  toChatEntries,
  useConversation,
  useAgentWorking,
  useOfflineConversation,
  type ChatPrompt,
} from "@sigo/conversations/headless";
import type { ProjectedTerminalProgram } from "@sigo/environment/contract";
import { chatFileSearch, chatImageReadBytes } from "@sigo/files/client";
import { InboxResume } from "@sigo/terminals/client";
import {
  quickReplyInputSchema,
  quickReplySendSchema,
  requestIdentity,
  sameTerminalReference,
  type InboxEntry,
  type TerminalInbox,
  type TerminalReference,
} from "@sigo/terminals/contract";
import { useEffect, useMemo, useEffectEvent, useState } from "react";
import { Platform, View } from "react-native";
import { fromByteArray, toByteArray } from "react-native-quick-base64";

import { conversationsClientFor } from "./conversations-channel.ts";
import { previewInboxRequest, replyInboxRequest, subscribeInbox } from "./environment-api.ts";
import type { EnvironmentConnection } from "./environment/connection.ts";
import { filesClientFor } from "./files-channel.ts";
import { sendCardReply } from "./inbox/card-reply.ts";
import { useNow } from "./inbox/inbox-screen.tsx";
import { usePageHeader } from "./page-header/page-header-slot.tsx";
import type { PageHeader } from "./page-header/page-header.ts";
import { mobileOfflineSnapshot } from "./security/offline-snapshot.ts";
import { TerminalChatBanners } from "./terminal-chat-banners.tsx";
import { TerminalChatDraftGuard, useTerminalChatDraftGuard } from "./terminal-chat-draft-guard.tsx";
import { useTerminalChatImages } from "./terminal-chat-images.ts";
import {
  CLIPBOARD_FAILURES,
  type TerminalClipboardOperation,
} from "./terminal-clipboard-operation.ts";
import { useTerminalDraft, type TerminalDraftTarget } from "./terminal-drafts.ts";
import { TerminalSystemPaste, type ClipboardContent } from "./terminal-system-paste.tsx";
import { ChatThread } from "./ui/index.ts";

// Chat view of an agent terminal on the phone (ADR-0012, decisions 0034, 0094, SIGO-496): the conversation from the
// computer's Chat channel, the request card from its Inbox, and sending into the same terminal.

/** Replying via Relay takes two round trips (verify and send). */
const KEY_TIMEOUT_MS = 25_000;
const LOADING = { status: "loading" } as const;
/** Pause before following the Inbox again after its stream ends. */
const INBOX_RETRY_MS = 3_000;
/** How long the system paste button may take to hand over the clipboard once tapped. */
const CLIPBOARD_READ_MS = 15_000;

/**
 * Whether a terminal's agent has a Chat adapter (ADR-0086). The program table resolves the reported app
 * (`claude-code`, `codex`) to its key, so any agent under that key counts; `agent` says the agent reported it, as
 * Web's `status.app` check does.
 */
export function hasChatSource(program: ProjectedTerminalProgram | undefined): boolean {
  if (program?.agent !== true) return false;
  return CHAT_AGENTS.some(
    (agent) => agent.program === program.key && missingChatSource(agent.app) === undefined,
  );
}

/** The card's content: `asked` and the keys around several questions' picks are how Chat answers, not what it draws. */
function shownPrompt({
  asked: _asked,
  start: _start,
  next: _next,
  submit: _submit,
  ...prompt
}: ChatPrompt): Omit<ChatPrompt, "asked" | "start" | "next" | "submit"> {
  return prompt;
}

/** This terminal's Inbox entry and how many others wait, followed while `enabled`. */
function useTerminalInbox(
  environment: EnvironmentConnection,
  reference: TerminalReference,
  enabled: boolean,
): { readonly entry: InboxEntry | undefined; readonly others: number } {
  const [inbox, setInbox] = useState<TerminalInbox>();
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const resume = new InboxResume();
    void (async () => {
      while (!signal.aborted) {
        try {
          for await (const next of subscribeInbox(environment, signal, resume)) setInbox(next);
        } catch {
          // Stream refused or dropped: the card keeps its last state and the stream is opened again.
        }
        await new Promise((resolve) => setTimeout(resolve, INBOX_RETRY_MS));
      }
    })();
    return () => controller.abort();
  }, [environment, enabled]);
  const entries = enabled ? (inbox?.entries ?? []) : [];
  return {
    entry: entries.find((entry) => sameTerminalReference(entry.reference, reference)),
    others: entries.filter(
      (entry) => entry.state === "needs_you" && !sameTerminalReference(entry.reference, reference),
    ).length,
  };
}

export function TerminalChat({
  environment,
  reference,
  draftTarget,
  cwd,
  active,
  pageHeader,
  onTerminal,
  onNeedsTerminalOpen,
  onInbox,
  onOpenDiff,
  onViewing,
}: {
  readonly environment: EnvironmentConnection;
  readonly reference: TerminalReference;
  /** Draft identity including service origin and Environment ID for scoped in-memory storage. */
  readonly draftTarget: TerminalDraftTarget;
  /** The terminal's working folder: `@` mentions are relative to it. */
  readonly cwd?: string | null | undefined;
  /** In the foreground: the conversation and Inbox are followed only then. */
  readonly active: boolean;
  /** Native bar description (title, place subtitle, and More), declared to the stack host while mounted. */
  readonly pageHeader?: PageHeader | undefined;
  readonly onTerminal: () => void;
  /** Temporary detour to Terminal from the Needs-the-terminal banner that auto-returns on clearance. */
  readonly onNeedsTerminalOpen?: (() => void) | undefined;
  readonly onInbox: () => void;
  readonly onOpenDiff?: ((file: string) => void) | undefined;
  /** Reading this terminal's conversation counts as viewing it, like the terminal view's live frame. */
  readonly onViewing?: ((viewing: boolean) => void) | undefined;
}) {
  usePageHeader(pageHeader);
  const client = active ? conversationsClientFor(environment) : undefined;
  const { terminalId: address, coreId, environmentId } = reference;
  const cache = useMemo(
    () =>
      mobileOfflineSnapshot(
        environment.access,
        "conversation:" + JSON.stringify([environmentId, coreId, address]),
        128 * 1024,
      ),
    [address, coreId, environment.access, environmentId],
  );
  const conversation = useConversation(client, reference, cache, true);
  const savedEntries = useOfflineConversation(conversation, cache, environment.access?.signal);
  // Offline, the conversation is only shown: nothing can be sent, stopped, answered or loaded until it opens again.
  const offline = conversation.status === "open" && conversation.offline;
  const state = offline ? LOADING : conversation;
  const saved = Boolean(savedEntries?.length);
  const { entry, others } = useTerminalInbox(environment, reference, active);
  useAgentWorking(client, reference, entry?.state);
  const [draft, setDraft] = useTerminalDraft(draftTarget, "chat", {
    accessSignal: environment.access?.signal,
  });
  const [sending, setSending] = useState(false);
  const [notice, setNoticeState] = useState({ text: "", terminal: false });
  // `terminal`: the notice offers Open in terminal, where the agent can be handled by hand.
  const setNotice = (text: string, terminal = false) => setNoticeState({ text, terminal });
  const canAttach = Boolean(client) && (state.status === "open" || state.status === "notStarted");
  const attachments = useTerminalChatImages({
    client,
    reference,
    enabled: Platform.OS === "ios" && canAttach,
    conversationId: state.status === "open" ? state.conversationId : undefined,
    accessSignal: environment.access?.signal,
    onNotice: setNotice,
  });
  const draftGuard = useTerminalChatDraftGuard({
    client,
    reference,
    images: attachments.images,
    onClearImages: attachments.remove,
    onNotice: setNotice,
    onTerminal,
  });
  const now = useNow();
  const request = entry?.state === "needs_you" && entry.request ? entry.request : undefined;
  // The question that was answered from here, which the conversation can still show open (decision 0131).
  const [answered, setAnswered] = useState<string>();
  // The question and its options as the agent's adapter reports them (decision 0131): an Inbox request's, else a
  // question the agent asked without stopping for it, while it works.
  const inProgress = entry?.state === "in_progress";
  const asked =
    !request && state.status === "open" ? chatAsked(state.entries, inProgress) : undefined;
  const prompt =
    request && entry
      ? chatPrompt(state.status === "open" ? state.entries : undefined, {
          ...entry,
          blockedAt: request.blockedAt,
        })
      : asked?.asked === answered
        ? undefined
        : asked;
  // Without options the card offers bare keys; the terminal's last lines say what they answer (as on Web). Read once
  // per request, so a prompt redrawn while it waits is not followed.
  const bare =
    request !== undefined &&
    prompt !== undefined &&
    !prompt.options &&
    !prompt.inTerminal &&
    !prompt.questions;
  const tailFor = bare && request ? JSON.stringify(requestIdentity(request)) : undefined;
  const [tail, setTail] = useState<{ readonly key: string; readonly lines: readonly string[] }>();
  const readTail = useEffectEvent((key: string, signal: AbortSignal) => {
    if (!request) return;
    previewInboxRequest(environment, request, signal).then(
      (preview) => {
        if (!signal.aborted && preview.status === "current") setTail({ key, lines: preview.tail });
      },
      () => undefined,
    );
  });
  useEffect(() => {
    if (!tailFor) return;
    const controller = new AbortController();
    readTail(tailFor, controller.signal);
    return () => controller.abort();
  }, [tailFor]);
  const { status, detail, retry } = chatViewStatus(state);
  const viewing = state.status === "open";
  const reportViewing = useEffectEvent((value: boolean) => onViewing?.(value));
  useEffect(() => {
    reportViewing(viewing);
    return () => reportViewing(false);
  }, [viewing]);

  /** Stops the agent's turn; when core saw no stop, says why and offers the terminal (SIGO-511). */
  async function stop(): Promise<void> {
    setNotice("");
    const outcome = client ? await client.stop(reference) : "not_open";
    if (outcome !== "stopped") setNotice(CHAT_STOP_FAILURE_COPY[outcome], true);
  }

  /** What a paste puts before the message: an uploaded image's path, or the text pasted; why not otherwise. */
  async function pasted(
    content: ClipboardContent,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    setNotice("");
    if (content.kind === "text") return content.text || undefined;
    if (content.kind !== "image") {
      setNotice(CLIPBOARD_FAILURES[content.kind]);
      return undefined;
    }
    const image = { type: content.type, bytes: toByteArray(content.data) };
    const outcome = client ? await client.uploadImage(reference, image, signal) : "not_open";
    if (typeof outcome !== "string") return outcome.path;
    if (!signal.aborted) setNotice(CHAT_IMAGE_FAILURE_COPY[outcome]);
    return undefined;
  }

  /** A paste from the system paste button, handed to the thread so Send waits for its upload. */
  function startPaste(
    track: (upload: Promise<string | undefined>) => void,
  ): TerminalClipboardOperation {
    const controller = new AbortController();
    // The executor runs at once, so `settle` is set before anything can call it.
    let settle: ((text: string | undefined) => void) | undefined;
    track(new Promise((resolve) => (settle = resolve)));
    // The system may never hand the clipboard over; Send must not wait on it forever.
    const reading = setTimeout(() => controller.abort(), CLIPBOARD_READ_MS);
    controller.signal.addEventListener("abort", () => settle?.(undefined), { once: true });
    return {
      signal: controller.signal,
      cancel: () => controller.abort(),
      // Chat uploads through its own channel, whoever controls the terminal.
      controlChanged: () => undefined,
      async complete(content) {
        clearTimeout(reading);
        settle?.(await pasted(content, controller.signal));
      },
    };
  }

  /** Answers a question the agent did not stop for through the conversation, which checks it is still open. */
  function answer(entry: string, keys: readonly string[]) {
    if (!client) return;
    setSending(true);
    setNotice("");
    void client.answer(reference, entry, keys).then((outcome) => {
      setSending(false);
      if (outcome === "sent" || outcome === "stale") setAnswered(entry);
      if (outcome !== "sent") setNotice(CHAT_ANSWER_FAILURE_COPY[outcome], true);
    });
  }

  function onKey(key: string) {
    if (prompt) sendKeys(chatPromptKeys(prompt, key));
  }

  /** Several questions answered on the card (decision 0141): every pick goes in one reply, in order. */
  function onAnswer(picks: readonly (readonly string[])[]) {
    if (prompt) sendKeys(chatAnswerKeys(prompt, picks));
  }

  function sendKeys(keys: readonly string[]) {
    if (sending || !prompt) return;
    if (prompt.asked !== undefined) return answer(prompt.asked, keys);
    // One key goes as a key, which every computer takes; several as a sequence.
    const input =
      keys.length === 1
        ? quickReplyInputSchema.safeParse({ kind: "key", key: keys[0] })
        : quickReplySendSchema.safeParse({ kind: "keys", keys });
    if (!request || !input.success) return;
    const key =
      input.data.kind === "key"
        ? input.data.key
        : input.data.kind === "keys"
          ? input.data.keys
          : undefined;
    if (key === undefined) return;
    setSending(true);
    setNotice("");
    void sendCardReply({
      environment,
      request,
      key,
      question: promptIdentity(prompt),
      signal: AbortSignal.timeout(KEY_TIMEOUT_MS),
      preview: previewInboxRequest,
      send: replyInboxRequest,
    }).then((outcome) => {
      setSending(false);
      if (outcome.kind === "unconfirmed")
        setNotice("Could not confirm the key reached the terminal. Check the terminal first.");
      else if (outcome.kind === "failed")
        setNotice("Could not reach the computer. Nothing was sent.");
      else if (outcome.kind === "forbidden") setNotice(CHAT_ANSWER_FAILURE_COPY.forbidden);
      else if (outcome.kind === "refused")
        setNotice("This device can no longer reach this computer. Nothing was sent.");
    });
  }

  const needsTerminal =
    !saved && (state.status === "open" || state.status === "notStarted")
      ? state.needsTerminal
      : undefined;

  return (
    <View style={{ flex: 1 }}>
      <TerminalChatBanners
        needsTerminal={needsTerminal}
        notice={notice}
        saved={saved}
        onTerminal={onTerminal}
        onNeedsTerminalOpen={onNeedsTerminalOpen}
      />
      <ChatThread
        // While the agent waits on the user, the current turn keeps its steps in view (decision 0102).
        entries={toChatEntries(state.status === "open" ? state.entries : (savedEntries ?? []), {
          live: prompt !== undefined,
        })}
        status={saved ? "open" : status}
        statusDetail={detail}
        onRetry={retry ? () => client?.retry(reference) : undefined}
        request={
          prompt && {
            ...shownPrompt(prompt),
            ...(tail && tail.key === tailFor && { tail: tail.lines }),
            // A question asked mid-turn: the agent is working, not waiting.
            waitedSince: prompt.asked === undefined ? (entry?.since ?? null) : null,
            now,
            others,
          }
        }
        loadingOlder={state.status === "open" && state.older === "loading"}
        onLoadOlder={
          state.status === "open" && state.older === "available"
            ? () => client?.loadOlder(reference)
            : undefined
        }
        agentName={chatAgentName(entry?.agent)}
        draft={draft}
        onDraftChange={setDraft}
        offlineSnapshot={saved}
        onSend={draftGuard.send}
        // Stop shows while core reports the agent working (SIGO-511).
        onStop={client && state.status === "open" && inProgress ? stop : undefined}
        onKey={onKey}
        onAnswer={onAnswer}
        onTerminal={onTerminal}
        onInbox={onInbox}
        onOpenDiff={onOpenDiff}
        readImage={
          client && !saved
            ? async (path, signal) => {
                if (path.startsWith("[Image ")) return attachments.preview(path);
                const result = await chatImageReadBytes(filesClientFor(environment), reference)(
                  path,
                  signal,
                );
                return result ? `data:${result.mime};base64,${fromByteArray(result.bytes)}` : null;
              }
            : undefined
        }
        listCommands={
          client && state.status === "open" ? () => client.commands(reference) : undefined
        }
        searchFiles={
          client && state.status === "open"
            ? chatFileSearch(filesClientFor(environment), reference, cwd ?? undefined)
            : undefined
        }
        onAttach={Platform.OS === "ios" && canAttach ? attachments.open : undefined}
        images={
          Platform.OS === "ios"
            ? {
                items: attachments.images,
                pending: attachments.pending,
                failed: attachments.failed,
                onRemove: (id) => attachments.remove([id]),
              }
            : undefined
        }
        attach={
          Platform.OS !== "ios" && canAttach
            ? (track) => <TerminalSystemPaste plain onStart={() => startPaste(track)} />
            : undefined
        }
      />
      <TerminalChatDraftGuard
        draft={draftGuard.draft}
        replacing={draftGuard.replacing}
        onReplace={() => void draftGuard.replace()}
        onOpenTerminal={draftGuard.openTerminal}
        onCancel={draftGuard.cancel}
      />
    </View>
  );
}
