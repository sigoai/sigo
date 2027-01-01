import { type Accessor, computed, effect, signal, View } from "nsh";
import { SigoFiles, type SidebarInboxSliceVm, type TerminalTargetVm } from "sigo-native";

import { bindAnswerKeys } from "../shortcuts/answer-keys.ts";
import { runComponentCommand } from "../shortcuts/command-handlers.ts";
import { copyText } from "../ui/index.ts";
import { createChatFollow } from "./chat-follow.ts";
import { createChatInbox } from "./chat-inbox.ts";
import { createChatModel } from "./chat-model.ts";
import { type ChatSession, createChatSession, phaseOf } from "./chat-session.ts";
import type { ChatFileChange } from "./chat-state.ts";
import { ChatComposer } from "./ChatComposer.tsx";
import type { OpenChatFile } from "./ChatLines.tsx";
import { FINISHED_WORDS, type NextStep } from "./ChatNextStep.tsx";
import { ChatPanel } from "./ChatPanel.tsx";
import { ChatLoading, ChatSentence, ChatStart } from "./ChatStart.tsx";
import { ChatThread } from "./ChatThread.tsx";
import { patchOf } from "./line-patch.ts";

const COPIED_MS = 1500;
/** The height of an empty message field with its settings, until the real one is measured. */
const COMPOSER_HEIGHT = 92;

export interface ChatPaneProps {
  readonly paneId: string;
  readonly terminal: Accessor<TerminalTargetVm>;
  /** This Chat is on screen. Only then is its conversation followed. */
  readonly active: Accessor<boolean>;
  /** Whether this pane has the keyboard: number keys answer in one Chat only. */
  readonly focused: Accessor<boolean>;
  /** Name of the terminal's computer, and the folder the agent works in. */
  readonly computer: Accessor<string>;
  readonly folder: Accessor<string>;
  /** The terminal's computer is this one, so its files open in the apps here. */
  readonly isLocal: Accessor<boolean>;
  /** Opens a file of the terminal's computer, or what a patch changed in it. */
  readonly onOpenFile: (path: string, patch: string | null) => void;
  /** Shows all changes of the Space; null where nothing can show them. */
  readonly onViewChanges: (() => void) | null;
  /** The conversation and what waits on every computer, for fixtures. */
  readonly session?: ChatSession;
  readonly inbox?: Accessor<SidebarInboxSliceVm | undefined>;
}

/** What Undo asks the agent for: it takes its changes back itself. */
function undoMessage(files: readonly ChatFileChange[]): string {
  const which = files.length === 1 ? "this file" : `these ${files.length} files`;
  const list = files.map(({ path }) => `- ${path}`).join("\n");
  return `Undo the changes you made to ${which} in your last turn and restore them to their previous state:\n${list}`;
}

/** The Chat of one agent terminal, in the pane of its terminal (`ChatThread`, ADR-0102). */
export function ChatPane(props: ChatPaneProps) {
  const session = props.session ?? createChatSession(props.paneId, props.terminal, props.active);
  const follow = createChatFollow(session.rows);
  /** The request whose `Next` a message sent since has taken away. */
  const moved = signal<string | null>(null);
  const chat = createChatModel({
    session,
    active: props.active,
    computer: () => props.computer() || "the computer",
    onSent: () => {
      moved.set(session.view().answeredHere);
      follow.toEnd(false);
    },
  });
  const { compose, answers } = chat;
  const { approval, nextName } = createChatInbox(props.terminal, props.inbox);

  const idle = phaseOf(chat.status, "idle");
  const blank = computed(() => compose.value() === "" && compose.attachments.items().length === 0);
  const step = computed<NextStep>(() => {
    if (approval() || (chat.top() !== "none" && chat.top() !== "side")) return "none";
    const changed = (session.rows().at(-1)?.end?.files.length ?? 0) > 0;
    const { sent, answeredHere } = session.view();
    if (idle() && chat.mayType() && changed && sent.length === 0 && blank()) return "finished";
    return answeredHere !== null && answeredHere !== moved() && nextName() !== "" ? "next" : "none";
  });
  const inFront = computed(() => props.active() && props.focused());
  const takesKeys = computed(() => inFront() && blank());
  bindAnswerKeys({
    face: () => JSON.stringify([step(), chat.top(), answers.request()?.id, answers.question()?.id]),
    enabled: takesKeys,
    onKey: (key) => {
      const index = Number(key) - 1;
      const option = chat.top() === "request" ? answers.question()?.options[index] : undefined;
      const words = FINISHED_WORDS[index];
      if (option) answers.choose(option);
      else if (step() === "finished" && words) compose.say(words);
    },
  });

  const openFile: OpenChatFile = ({ path, diff, changed }) => {
    if (changed === undefined) {
      props.onOpenFile(path, diff ? patchOf(path, diff) : null);
      return;
    }
    // A change that Files cannot show any more opens the file.
    void SigoFiles.readChange(changed)
      .catch(() => null)
      .then((patch) => props.onOpenFile(path, patch || null));
  };

  const copiedId = signal("");
  effect(() => {
    if (copiedId() === "") return;
    const timer = setTimeout(() => copiedId.set(""), COPIED_MS);
    return () => clearTimeout(timer);
  });
  const copy = (id: string, text: string) =>
    void copyText(text, "the message").then((copied) => {
      if (copied) copiedId.set(id);
    });

  /** The composer floats over the conversation, which keeps this much room for it at its end. */
  const composerHeight = signal(COMPOSER_HEIGHT);
  const place = () => {
    switch (chat.place()) {
      case "rows":
        return (
          <ChatThread
            paneId={props.paneId}
            chat={chat}
            follow={follow}
            room={composerHeight}
            onOpenFile={openFile}
            filePlace={{ folder: props.folder, isLocal: props.isLocal }}
            imageOf={compose.attachments.sentPreview}
            copiedId={copiedId}
            onCopy={copy}
            onUndo={() => (chat.mayType() ? (files) => compose.say(undoMessage(files)) : null)}
            onViewChanges={props.onViewChanges}
          />
        );
      case "start":
        return (
          <ChatStart
            agent={chat.agent}
            agentName={chat.agentName}
            folder={props.folder}
            onIdea={() => (chat.mayType() ? compose.setValue : null)}
          />
        );
      case "screen":
        return (
          <If when={chat.panel()}>
            {(panel) => (
              <ChatPanel
                whole
                panel={panel}
                agentName={chat.agentName}
                title={() => "Shown as in the terminal"}
                text={chat.sentence}
                problem={compose.problem}
                onPress={() => (chat.mayType() ? compose.press : null)}
              />
            )}
          </If>
        );
      case "sentence":
        return <ChatSentence text={chat.sentence()} />;
      case "loading":
        return <ChatLoading />;
      default:
        return <View class="flex-1" />;
    }
  };

  return (
    <View testID={`pane-chat-surface-${props.paneId}`} class="flex-1">
      <View
        class="flex-1"
        style={{ paddingBottom: chat.place() === "rows" ? 0 : composerHeight() }}
      >
        {place}
      </View>
      <ChatComposer
        floats={() => chat.place() === "rows"}
        onHeight={(height) => composerHeight.set(height)}
        chat={chat}
        computer={() => props.computer() || "the computer"}
        place={() => `${props.terminal().terminalId} ${props.folder()}`}
        inFront={inFront}
        takesKeys={takesKeys}
        step={step}
        nextName={nextName}
        approval={approval}
        onNext={() => runComponentCommand("next-attention")}
        onOpenFile={openFile}
      />
    </View>
  );
}
