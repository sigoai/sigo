import { type Accessor, computed, effect, type InputRef, signal, untracked, View } from "nsh";

import type { OperationApprovalVm } from "../inbox/index.ts";
import { glassClass, glassStyle } from "../ui/index.ts";
import { createCommandMenu } from "./chat-commands.ts";
import type { ChatModel } from "./chat-model.ts";
import { ChatApproval } from "./ChatApproval.tsx";
import { ChatCommandList } from "./ChatComposerMenus.tsx";
import { ChatField } from "./ChatField.tsx";
import type { OpenChatFile } from "./ChatLines.tsx";
import { ChatNextStep, type ChatNextStepProps } from "./ChatNextStep.tsx";
import { ChatPanel } from "./ChatPanel.tsx";
import { AnsweredCard, ChatRequestCard } from "./ChatRequestCard.tsx";
import { ChatSettingsRow } from "./ChatSettingsRow.tsx";
import { ChatProblem, ChatSide } from "./ChatSide.tsx";

export interface ChatComposerProps extends Omit<ChatNextStepProps, "keysWork" | "onSay"> {
  readonly chat: ChatModel;
  readonly computer: Accessor<string>;
  /** The terminal and the folder of its agent: each has a list of commands and skills of its own. */
  readonly place: Accessor<string>;
  /** The operation that this agent asks approval for. */
  readonly approval: Accessor<OperationApprovalVm | null>;
  /** This Chat has the keyboard of its window. */
  readonly inFront: Accessor<boolean>;
  /** Nothing is written, so number and arrow keys may answer. */
  readonly takesKeys: Accessor<boolean>;
  readonly onOpenFile: OpenChatFile;
  /** It lies over a conversation, not over a page that ends above it. */
  readonly floats: Accessor<boolean>;
  readonly onHeight: (height: number) => void;
}

/**
 * The bottom of a chat (`ChatThread` and `ChatComposer`, decision 0198): one card with what waits
 * on top and the message field as its last row, and the settings under it.
 */
export function ChatComposer(props: ChatComposerProps) {
  const { chat } = props;
  const { compose } = chat;
  const focused = signal(false);
  const field = signal<InputRef | undefined>(undefined);
  const composing = signal(false);
  const caret = signal(0);
  const menu = createCommandMenu({
    enabled: () => compose.target() === "message" && focused(),
    composing,
    draft: compose.value,
    caret,
    owner: () => `${chat.agent()} ${props.place()}`,
    runs: compose.canSend,
    read: chat.session.readCommands,
    onWrite: (draft, at) => {
      compose.setValue(draft);
      caret.set(at);
      field()?.setSelection(at);
    },
    onRun: compose.say,
  });
  const keysWork = computed(() => props.takesKeys() && !focused());
  const needsYou = () => !["none", "side"].includes(chat.top());

  /** Glass lets the conversation show through; a question is read on an opaque card. */
  const isGlass = () => props.floats() && !needsYou();
  const frame = () =>
    `border-[0.5px] border-line bg-surface-popover ${needsYou() || focused() ? "shadow-md" : "shadow-sm"}`;

  // A chat that opens for no other reason has the keyboard in its message field (rule A16).
  effect(() => {
    const node = field();
    if (props.inFront() && node && !untracked(needsYou)) node.focus();
  });
  // It opens before its state is read. A question that then turns out to wait takes the keyboard
  // back, or its number keys would not work (rules A6 and A16).
  const read = computed(() => chat.status() !== null);
  effect(() => {
    if (!read()) return;
    untracked(() => {
      if (chat.top() === "request" && props.takesKeys() && !composing()) field()?.blur();
    });
  });

  return (
    <View
      class="absolute inset-x-0 bottom-0 items-center"
      style={{ pointerEvents: "box-none" }}
      onLayout={(event) => props.onHeight(event.bounds.size.height)}
    >
      <View
        testID="chat-composer"
        class="w-full max-w-[720px] gap-1 px-5 pb-2"
        style={{ pointerEvents: "box-none" }}
      >
        <ChatNextStep
          step={props.step}
          nextName={props.nextName}
          keysWork={keysWork}
          onSay={compose.say}
          onNext={props.onNext}
        />
        <If when={props.approval()}>{(approval) => <ChatApproval approval={approval} />}</If>
        <If when={chat.top() !== "none" || chat.hasField()}>
          <View class="relative z-10">
            <If when={menu.open()}>
              <ChatCommandList menu={menu} />
            </If>
            <View
              testID="chat-card"
              class={`rounded-(--radius-panel) corner-squircle ${isGlass() ? glassClass(frame()) : frame()}`}
              style={isGlass() ? glassStyle("surface-glass-tint-field") : {}}
            >
              <CardTop
                chat={chat}
                computer={props.computer}
                keysWork={keysWork}
                onOpenFile={props.onOpenFile}
                onEditUnsent={() => {
                  compose.editUnsent();
                  field()?.focus();
                }}
              />
              <If when={chat.top() !== "none" && chat.hasField()}>
                <View class="mx-[18px] h-[0.5px] bg-line-hair" />
              </If>
              <If when={chat.hasField()}>
                <ChatField
                  chat={chat}
                  menu={menu}
                  focused={focused}
                  composing={composing}
                  onCaret={(at) => caret.set(at)}
                  inFront={props.inFront}
                  onRef={(node) => field.set(node)}
                  onOpenFile={props.onOpenFile}
                />
              </If>
            </View>
          </View>
        </If>
        <View class="relative">
          {/* The conversation ends behind the card, so nothing runs under the words of this row. */}
          <View class="absolute inset-x-0 -top-5 -bottom-2 bg-surface-pane" />
          <If when={chat.status()}>
            <ChatSettingsRow chat={chat} />
          </If>
        </View>
      </View>
    </View>
  );
}

function CardTop(
  props: Pick<ChatComposerProps, "chat" | "computer" | "onOpenFile"> & {
    readonly keysWork: Accessor<boolean>;
    readonly onEditUnsent: () => void;
  },
) {
  const { chat } = props;
  const { compose } = chat;
  const retry = { id: "retry", label: "Try again", run: chat.session.retry };
  return (
    <>
      {() => {
        switch (chat.top()) {
          case "unsent":
            return (
              <ChatProblem
                title="The terminal has text that was not sent"
                text={`“${compose.unsent() ?? ""}”`}
                actions={[
                  { id: "send", label: "Send mine instead", run: compose.sendInstead },
                  { id: "edit", label: "Edit that text", run: props.onEditUnsent },
                ]}
              />
            );
          case "failed":
            return <ChatProblem title="This conversation did not load" actions={[retry]} />;
          case "waiting":
            return (
              <ChatProblem
                title={`Still waiting for ${props.computer()}`}
                text="It may be asleep or have a weak connection. The chat opens as soon as it replies."
                actions={[retry]}
              />
            );
          case "request":
            return (
              <ChatRequestCard
                answers={chat.answers}
                keysWork={props.keysWork}
                onOpenFile={props.onOpenFile}
              />
            );
          case "panel":
            return (
              <If when={chat.panel()}>
                {(panel) => (
                  <ChatPanel
                    panel={panel}
                    agentName={chat.agentName}
                    title={() => panel().title}
                    text={() => panel().text}
                    problem={compose.problem}
                    onPress={() => (chat.mayType() ? compose.press : null)}
                  />
                )}
              </If>
            );
          case "answered":
            return (
              <If when={chat.answered()}>{(answered) => <AnsweredCard answered={answered} />}</If>
            );
          case "side":
            return <ChatSide chat={chat} onOpenFile={props.onOpenFile} />;
          default:
            return null;
        }
      }}
    </>
  );
}
