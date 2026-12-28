import {
  type Accessor,
  computed,
  effect,
  type InputRef,
  keymap,
  type Signal,
  signal,
  Text,
  View,
} from "nsh";
import { Input } from "nsh/base";

import { Icon, Tooltip } from "../ui/index.ts";
import { MAX_IMAGE_BYTES } from "./chat-attachments.ts";
import type { CommandMenu } from "./chat-commands.ts";
import type { ChatModel } from "./chat-model.ts";
import { phaseOf } from "./chat-session.ts";
import { bindSuggestionField } from "./chat-suggestion.ts";
import { ChatComposerAttachments } from "./ChatComposerAttachments.tsx";
import { ChatPlusMenu } from "./ChatComposerMenus.tsx";
import type { OpenChatFile } from "./ChatLines.tsx";

/** What was typed for the thing before does not go into what has just come up (rule A6). */
const NEW_TARGET_MS = 600;

const TEXT = "min-w-0 flex-1 bg-transparent px-1 text-(--text-body-xl) text-fg";
const ROUND =
  "h-[32px] shrink-0 items-center justify-center rounded-(--radius-capsule) focus-visible:outline-2 focus-visible:outline-line-focus cursor-default";

function nowMs(): number {
  return Date.now();
}

export interface ChatFieldProps {
  readonly chat: ChatModel;
  readonly menu: CommandMenu;
  readonly focused: Signal<boolean>;
  /** An input method composes in the field. */
  readonly composing: Signal<boolean>;
  readonly onCaret: (at: number) => void;
  /** This Chat has the keyboard of its window. */
  readonly inFront: Accessor<boolean>;
  readonly onRef: (field: InputRef) => void;
  readonly onOpenFile: OpenChatFile;
}

/** The last row of the card: a message, an answer, or what is typed into the agent's screen. */
export function ChatField(props: ChatFieldProps) {
  const { chat, menu, focused, composing } = props;
  const { compose, answers, agentName } = chat;
  const field = signal<InputRef | undefined>(undefined);
  const setField = (node: InputRef) => {
    field.set(node);
    props.onRef(node);
  };

  const targetId = computed(() => {
    if (compose.target() === "panel") return chat.panel()?.id ?? "";
    return `${answers.request()?.id ?? ""}/${answers.question()?.id ?? ""}`;
  });
  let targetAt = 0;
  effect(() => {
    targetId();
    targetAt = nowMs();
  });
  const tooSoon = () => compose.target() !== "message" && nowMs() - targetAt < NEW_TARGET_MS;

  const secret = computed(() => chat.panel()?.secret ?? false);
  const idle = phaseOf(chat.status, "idle");
  const notStarted = phaseOf(chat.status, "notStarted");
  const suggestion = bindSuggestionField({
    suggestion: () => (compose.target() === "message" ? (idle()?.suggestion ?? "") || null : null),
    draft: compose.value,
    focused,
    composing,
    field,
    onTake: compose.setValue,
  });
  const label = () => {
    if (compose.target() === "panel") return "Type into this screen";
    if (answers.question()?.ownWords) {
      return answers.ticked().length > 0 ? "Or your own words" : "Or answer in your own words";
    }
    return `Message ${agentName()}`;
  };
  // Only shown, as in the agent's own field: Tab does not take it.
  const example = () => (compose.target() === "message" ? notStarted()?.example : "");
  const submit = () => {
    if (!tooSoon()) compose.submit();
  };

  const escapes = computed(
    () => props.inFront() && !composing() && (menu.open() || chat.working() !== null),
  );
  effect(() => {
    if (!escapes()) return;
    return keymap.bind(
      "escape",
      () => {
        if (menu.open()) menu.close();
        else compose.stop();
      },
      { when: "always" },
    );
  });
  // Letters are typed. The other keys that the agent's screen names go to it.
  const passedOn = computed(() => {
    const takes = props.inFront() && !composing() && compose.target() === "panel";
    if (!takes || compose.value() !== "" || !chat.mayType()) return "";
    const named = chat.panel()?.keys.filter(({ key }) => key.length > 1) ?? [];
    return named.map(({ key }) => key).join(" ");
  });
  effect(() => {
    if (passedOn() === "") return;
    const unbind = passedOn()
      .split(" ")
      .map((key) =>
        keymap.bind(
          key === "esc" ? "escape" : key,
          () => {
            if (!tooSoon()) compose.press(key);
          },
          { when: "always", forFocus: true },
        ),
      );
    return () => {
      for (const stop of unbind) stop();
    };
  });

  return (
    <View class="gap-2 p-2">
      <ChatComposerAttachments
        attachments={compose.attachments.items}
        onRemove={compose.attachments.remove}
        onOpenFile={props.onOpenFile}
      />
      <View class="flex-row items-end gap-1">
        <ChatPlusMenu
          disabled={compose.target() !== "message"}
          onAddImage={compose.attachments.pick}
          onAddFile={() => {
            const draft = compose.value();
            compose.setValue(`${draft}${draft === "" || /\s$/.test(draft) ? "" : " "}@`);
            field()?.focus();
          }}
        />
        <If
          when={secret()}
          else={
            <Input
              testID="chat-composer-input"
              accessibilityLabel={label()}
              accessibilityDescription={
                suggestion() === null ? "" : "Press Tab to use the suggestion"
              }
              value={compose.value()}
              onChange={({ value }) => compose.setValue(value)}
              ref={setField}
              // The field must not type the name of a file copied in Finder.
              pasteBehavior="report"
              pasteMaxSize={MAX_IMAGE_BYTES}
              onPaste={(event) => {
                const taken = compose.target() === "message" && compose.attachments.paste(event);
                if (!taken) field()?.insertText(event.text);
              }}
              onFocus={() => focused.set(true)}
              onBlur={() => focused.set(false)}
              onCompositionChange={(event) => composing.set(event.composing)}
              onSelectionChange={({ end }) => props.onCaret(end)}
              accessibilityActiveDescendant={menu.selected() === "" ? null : menu.selectedView()}
              multiline
              submitBehavior="submit"
              onSubmit={() => {
                // Return then ends the composition, and neither takes a row nor sends.
                if (composing()) return;
                if (!menu.pickSelected("run")) submit();
              }}
              placeholder={suggestion() ?? (example() || label())}
              // AppKit draws a line two points above the middle of its height.
              class={`${TEXT} min-h-[32px] max-h-[200px] pt-1.5 pb-0.5`}
            />
          }
        >
          <Input
            testID="chat-composer-secret"
            accessibilityLabel={label()}
            masked
            value={compose.value()}
            onChange={({ value }) => compose.setValue(value)}
            ref={setField}
            onFocus={() => focused.set(true)}
            onBlur={() => focused.set(false)}
            onSubmit={submit}
            placeholder={label()}
            class={`${TEXT} h-[32px] py-1`}
          />
        </If>
        <FieldButtons chat={chat} onSend={submit} />
      </View>
    </View>
  );
}

function FieldButtons(props: { readonly chat: ChatModel; readonly onSend: () => void }) {
  const { compose, answers, agentName, working } = props.chat;
  const ready = compose.canSend;
  /** Options ticked, and the person's own words as one more. */
  const count = () => {
    if (compose.target() !== "answer" || answers.ticked().length === 0) return 0;
    const words = answers.question()?.ownWords && compose.value().trim() !== "";
    return answers.ticked().length + (words ? 1 : 0);
  };
  const stops = computed(() => working() !== null && props.chat.mayType());
  return (
    <>
      <If when={stops()}>
        <View
          testID="chat-composer-stop"
          role="button"
          accessibilityLabel={`Stop ${agentName()}`}
          accessibilityState={{ disabled: compose.stopping() }}
          tooltip={<Tooltip>Stop (esc)</Tooltip>}
          class={`${ROUND} w-[32px] bg-fill-regular hover:bg-fill-strong ${compose.stopping() ? "opacity-45" : ""}`}
          onPress={compose.stop}
        >
          <View class="w-[10px] h-[10px] rounded-[2px] bg-fg" />
        </View>
      </If>
      <If when={!stops() || ready() || compose.held()}>
        <View
          testID="chat-composer-send"
          role="button"
          accessibilityLabel={
            count() > 0 ? `Send ${count()} ${count() === 1 ? "answer" : "answers"}` : "Send"
          }
          accessibilityState={{ disabled: !ready() }}
          class={`${ROUND} ${count() > 0 ? "flex-row gap-1.5 pl-3.5 pr-2.5" : "w-[32px]"} ${ready() ? "bg-fill-primary text-fg-on-primary hover:opacity-90" : "bg-fill-regular text-fg-muted"}`}
          onPress={props.onSend}
        >
          <If when={count() > 0}>
            <Text class="text-(--text-body) font-medium tabular-nums select-none">
              {`Send ${count()}`}
            </Text>
          </If>
          <Icon name="arrow-up" size="sm" tone={ready() ? "on-primary" : "muted"} />
        </View>
      </If>
    </>
  );
}
