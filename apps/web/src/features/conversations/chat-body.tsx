import type { ConversationState } from "@sigo/conversations/client";
import type { ConversationNeedsTerminalReason } from "@sigo/conversations/contract";
import {
  CHAT_NEEDS_TERMINAL_COPY,
  CHAT_NEEDS_TERMINAL_TITLE,
  chatStep,
  chatViewStatus,
  toChatEntries,
  useAgentSettings,
  useAgentSuggestion,
  useDraftGuard,
} from "@sigo/conversations/headless";
import { terminalImageTypeSchema } from "@sigo/terminals/contract";
import { SquareTerminal } from "lucide-react";

import { ChatThread } from "../../ui/chat-thread.tsx";
import { ReplyMarkdown } from "../../ui/code/reply-markdown.tsx";
import {
  Button,
  type ChatActivity,
  type ChatComposerOptions,
  type ChatDraftSlot,
  type ChatHandBack,
  type ChatNotice,
  type ChatThreadProps,
  type ChatUsage,
} from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import { ChatDraftGuardDialog } from "./chat-draft-guard-dialog.tsx";
import { imageNotice, sendNotice, settingNotice, stopNotice } from "./chat-notices.ts";
import { HighlightedToolLines } from "./chat-tool-lines.tsx";
import type { ChatRequestState } from "./use-chat-request.ts";
import type { ChatAgentActions, ChatImageUpload } from "./use-terminal-chat.ts";

type Notify = (notice: ChatNotice | undefined) => void;

async function uploadImage(
  agent: ChatAgentActions,
  image: Blob,
  signal: AbortSignal,
): ReturnType<ChatImageUpload> {
  const type = terminalImageTypeSchema.safeParse(image.type);
  if (!type.success) return "invalid";
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await image.arrayBuffer());
  } catch {
    // The picked file is gone or cannot be read.
    return "failed";
  }
  return agent.uploadImage({ type: type.data, bytes }, signal);
}

/** Uploads a composer image; resolves with its quoted path, or says why not and resolves with nothing. */
async function attachImage(
  agent: ChatAgentActions,
  notify: Notify,
  image: Blob,
  signal: AbortSignal,
): Promise<string | undefined> {
  const outcome = await uploadImage(agent, image, signal);
  if (typeof outcome !== "string") return outcome.path;
  // The user removed it: nothing to explain.
  if (!signal.aborted) notify(imageNotice(outcome));
  return undefined;
}

/**
 * Stops the agent's turn. Resolves with the message the agent put back into its input, when it does so and Stop came
 * before its answer: the last entry is then the user's own (decision 0119 section 8).
 */
async function stopTurn(
  agent: ChatAgentActions,
  state: ConversationState,
  notify: Notify,
): Promise<ChatHandBack | undefined> {
  const outcome = await agent.stop();
  notify(outcome === "stopped" ? undefined : stopNotice(outcome));
  if (outcome !== "stopped" || !agent.handsBack || state.status !== "open") return undefined;
  const last = state.entries.at(-1);
  return last?.kind === "user" ? { id: last.id, text: last.text } : undefined;
}

async function changeSetting(
  agent: ChatAgentActions,
  notify: Notify,
  configId: string,
  value: string,
): Promise<boolean> {
  const outcome = await agent.setConfig(configId, value);
  notify(outcome === "set" ? undefined : settingNotice(outcome));
  return outcome === "set";
}

function NeedsTerminalBanner({
  reason,
  onOpenTerminal,
}: {
  readonly reason: ConversationNeedsTerminalReason;
  readonly onOpenTerminal: () => void;
}) {
  return (
    <div
      role="alert"
      data-slot="chat-needs-terminal"
      className="m-1.5 flex flex-none items-center gap-2.5 rounded-row bg-status-attention-dim py-2 pr-2 pl-3 text-body text-fg ring-1 ring-line-hair ring-inset"
    >
      <SquareTerminal aria-hidden="true" className="size-4 flex-none text-status-attention" />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-medium text-fg">{CHAT_NEEDS_TERMINAL_TITLE}</span>
        <span className="text-body-sm text-fg-muted">{CHAT_NEEDS_TERMINAL_COPY[reason]}</span>
      </span>
      <Button type="button" variant="float" size="small" onClick={onOpenTerminal}>
        Open terminal
      </Button>
    </div>
  );
}

interface ChatFiles {
  readonly onOpenFile: NonNullable<ChatThreadProps["onOpenFile"]>;
  readonly searchFiles: ChatComposerOptions["searchFiles"];
  readonly renderImage: ChatThreadProps["renderImage"];
}

/** The conversation of a terminal's agent, what it asks, and the message field; or why Chat cannot show it. */
export function ChatBody({
  state,
  request,
  activity,
  agent,
  detailed,
  onDetailed,
  agentName,
  agentApp,
  where,
  usage,
  files,
  draftSlot,
  notice,
  onNotice,
  onTerminal,
  onNeedsTerminal,
  onRetry,
}: {
  readonly state: ConversationState;
  readonly request: ChatRequestState;
  readonly activity: ChatActivity | undefined;
  readonly agent: ChatAgentActions;
  readonly detailed: boolean;
  readonly onDetailed: (detailed: boolean) => void;
  readonly agentName: string;
  readonly agentApp: string | null | undefined;
  readonly where: ChatThreadProps["where"];
  readonly usage: ChatUsage | undefined;
  /** Files on the computer of the terminal, where something can show them. */
  readonly files?: ChatFiles | undefined;
  readonly draftSlot: ChatDraftSlot;
  /** The last action that did not go through; an action that works clears it. */
  readonly notice: ChatNotice | undefined;
  readonly onNotice: Notify;
  readonly onTerminal: () => void;
  readonly onNeedsTerminal: () => void;
  readonly onRetry: () => void;
}) {
  const draftGuard = useDraftGuard({
    send: agent.send,
    onTerminal,
    onSent: () => onNotice(undefined),
    onFailure: (reason) => onNotice(sendNotice(reason)),
    deferOpenTerminal: true,
  });
  const open = state.status === "open" ? state : undefined;
  const config = "config" in state ? state.config : undefined;
  const { settings, onSetting } = useAgentSettings(config, {
    working: activity !== undefined,
    free: !activity && !request.request && config !== undefined,
    setConfig: (configId, value) => changeSetting(agent, onNotice, configId, value),
  });
  const suggestion = useAgentSuggestion(agent.suggestion, {
    free: !activity && !request.request && open !== undefined,
    turn: open?.entries.at(-1)?.id,
  });
  const view = detailed ? "detailed" : "normal";
  const { status, detail, retry } = chatViewStatus(state);
  const needsTerminal =
    state.status === "open" || state.status === "notStarted" ? state.needsTerminal : undefined;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {needsTerminal && (
        <NeedsTerminalBanner reason={needsTerminal.reason} onOpenTerminal={onNeedsTerminal} />
      )}
      <ChatThread
        bare
        className="flex-1"
        // While the agent works or waits on the user, the current turn has not finished (decision 0150).
        entries={
          open
            ? toChatEntries(open.entries, {
                live: activity !== undefined || request.request !== undefined,
                view,
              })
            : []
        }
        view={view}
        onView={(next) => onDetailed(next === "detailed")}
        status={status}
        statusDetail={detail}
        onRetry={retry && onRetry}
        agent={agentApp}
        where={where}
        renderMarkdown={(text) => <ReplyMarkdown text={text} />}
        renderToolLines={(lines, path) => <HighlightedToolLines lines={lines} path={path} />}
        onCopy={(text) => copyText(text, "The message was not copied. Select it and copy it.")}
        onOpenFile={files?.onOpenFile}
        renderImage={files?.renderImage}
        composer={{
          agentName,
          attachImage: (image, signal) => attachImage(agent, onNotice, image, signal),
          listCommands: agent.commands,
          searchFiles: files?.searchFiles,
          suggestion,
          // Stop shows while core reports the agent working, the same signal as the live row (SIGO-511).
          onStop: activity && (() => stopTurn(agent, state, onNotice)),
          settings,
          onSetting,
          usage,
          draftSlot,
        }}
        loadingOlder={open?.older === "loading"}
        onLoadOlder={open?.older === "available" ? agent.loadOlder : undefined}
        request={request.request}
        activity={activity && open ? { ...activity, step: chatStep(open.entries) } : activity}
        onSend={(text) => draftGuard.send(text)}
        notice={notice}
        onDismissNotice={() => onNotice(undefined)}
        onKey={request.onKey}
        onAnswer={request.onAnswer}
        onTerminal={onTerminal}
      />
      <ChatDraftGuardDialog
        draft={draftGuard.draft}
        replacing={draftGuard.replacing}
        onReplace={() => void draftGuard.replace()}
        onOpenTerminal={draftGuard.openTerminal}
        onCancel={draftGuard.cancel}
      />
    </div>
  );
}
