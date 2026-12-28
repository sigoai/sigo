import { type Accessor, computed, signal, Text, View } from "nsh";

import { Icon, Popover, WorkingText } from "../ui/index.ts";
import type { ChatModel } from "./chat-model.ts";
import { steady } from "./chat-session.ts";
import type { ChatChoice, ChatChoices, ChatSetting } from "./chat-state.ts";
import { ChatLimits } from "./ChatLimits.tsx";

const FAILED: ChatChoices = {
  choices: [],
  moreCommand: "",
  refusal: { code: "unspecified", text: "The choices did not load. Try again.", draft: "" },
};
/** Widths of the menus on the board (`ChatComposer`); any other setting gets the last one. */
const MENU_WIDTHS: Readonly<Record<string, string>> = {
  model: "w-[460px]",
  effort: "w-[400px]",
};

/**
 * Under the card (`ChatComposer`): the agent's settings for this conversation, one note, and its
 * limits.
 */
export function ChatSettingsRow(props: { readonly chat: ChatModel }) {
  const { chat } = props;
  const { compose } = chat;
  const settings = steady(() => chat.status()?.settings ?? []);
  const limits = steady(() => chat.status()?.limits ?? null);
  const note = computed(() => {
    // What a key of the panel could not do is said on the panel.
    if (compose.problem() !== "" && compose.target() !== "panel") return compose.problem();
    const uploading = compose.uploading();
    if (uploading > 0) {
      const what = `Uploading ${uploading} ${uploading === 1 ? "image" : "images"}`;
      return compose.held() ? `${what}. It is sent when that is done.` : what;
    }
    if (chat.working() && compose.target() === "message" && compose.value().trim() !== "") {
      return `Sent when ${chat.agentName()} is done with this turn`;
    }
    return settings().find(({ problem }) => problem !== "")?.problem ?? "";
  });
  const failed = () => compose.problem() !== "" && compose.target() !== "panel";
  return (
    <View class="min-h-[28px] flex-row items-center gap-0.5 px-2.5">
      <View
        role="group"
        accessibilityLabel={`${chat.agentName()} settings`}
        class="min-w-0 shrink flex-row items-center gap-0.5"
      >
        <Each of={settings()} key={(setting) => setting.id}>
          {(setting) => <SettingMenu chat={chat} setting={setting} />}
        </Each>
      </View>
      <Text
        testID="chat-note"
        role="status"
        class={`min-w-0 flex-1 px-1.5 text-right text-(--text-label) tabular-nums ${failed() ? "text-danger" : "text-fg-subtle"}`}
      >
        {note()}
      </Text>
      <If when={limits()}>{(shown) => <ChatLimits limits={shown} agentName={chat.agentName} />}</If>
    </View>
  );
}

function SettingMenu(props: { readonly chat: ChatModel; readonly setting: Accessor<ChatSetting> }) {
  const { chat, setting } = props;
  const { compose, session } = chat;
  const open = signal(false);
  const read = signal<ChatChoices | null>(null);
  /** What was just chosen, until the agent has it. */
  const chosen = signal("");
  /** Empty when Sigo did not start the agent and it does not say; the button then has the name. */
  const value = () => chosen() || setting().waiting || setting().value;

  const setOpen = (next: boolean) => {
    // A press on the button also arrives as `onOpenChange`: the choices are read once.
    if (next === open()) return;
    open.set(next);
    if (!next) return;
    read.set(null);
    void session.readChoices(setting().id).then(
      (choices) => read.set(choices),
      () => read.set(FAILED),
    );
  };
  const choose = (choice: ChatChoice) => {
    open.set(false);
    compose.problem.set("");
    chosen.set(choice.label);
    void session.set(setting().id, choice.id).then((refusal) => {
      chosen.set("");
      if (refusal) compose.problem.set(refusal.text);
    });
  };
  const more = (command: string) => {
    open.set(false);
    compose.say(command);
  };

  return (
    <Popover
      open={open()}
      placement="top"
      align="start"
      offset={6}
      size="sm"
      class={`${MENU_WIDTHS[setting().id] ?? "w-[440px]"} p-1`}
      testID={`chat-setting-menu-${setting().id}`}
      onOpenChange={(event) => setOpen(event.open)}
      trigger={
        <View
          testID={`chat-setting-${setting().id}`}
          role="button"
          accessibilityLabel={value() ? `${setting().name}: ${value()}` : setting().name}
          accessibilityState={{ expanded: open() }}
          class={`h-[28px] min-w-0 shrink flex-row items-center gap-1 rounded-(--radius-capsule) px-2 focus-visible:outline-2 focus-visible:outline-line-focus cursor-default ${open() ? "bg-fill-regular text-fg" : "text-fg-muted hover:bg-fill-hover hover:text-fg"}`}
          onPress={() => setOpen(!open())}
        >
          <Text class="min-w-0 shrink truncate text-(--text-label) select-none">
            {value() || setting().name}
          </Text>
          <Icon name="chevron-down" size="xs" tone="muted" />
        </View>
      }
    >
      <View role="menu" accessibilityLabel={setting().name} class="text-(--text-body)">
        <Text class="px-2 pt-1.5 pb-1 text-(--text-label) font-medium text-fg-subtle select-none">
          {setting().name}
        </Text>
        <If
          when={read()}
          else={
            <View role="status" class="px-2 py-[5px]">
              <WorkingText class="text-(--text-body)" text="Loading" />
            </View>
          }
        >
          {(choices) => (
            <Choices choices={choices} onChoose={choose} onMore={more} mayType={chat.mayType} />
          )}
        </If>
        <View class="mt-1 -mx-1 border-t border-line-overlay-divider px-3 pt-2 pb-1.5">
          <Text class="text-(--text-label) text-fg-subtle select-none">
            {chat.working()
              ? `Only for this conversation. Changes when ${chat.agentName()} is done with this turn.`
              : "Only for this conversation."}
          </Text>
        </View>
      </View>
    </Popover>
  );
}

const CHOICE =
  "min-h-[28px] flex-row items-center gap-2 rounded-(--radius-inner) px-2 py-[5px] focus-visible:bg-fill-strong focus-visible:outline-none cursor-default";

function Choices(props: {
  readonly choices: Accessor<ChatChoices>;
  readonly mayType: Accessor<boolean>;
  readonly onChoose: (choice: ChatChoice) => void;
  readonly onMore: (command: string) => void;
}) {
  return (
    <>
      <If when={props.choices().refusal}>
        {(refusal) => <Text class="px-2 py-[5px] text-danger">{refusal().text}</Text>}
      </If>
      <Each of={props.choices().choices} key={(choice) => choice.id}>
        {(choice) => (
          <View
            testID={`chat-choice-${choice().id}`}
            role="menuitemradio"
            accessibilityState={{ checked: choice().current, disabled: !props.mayType() }}
            focusable
            class={`${CHOICE} ${choice().current ? "bg-fill-strong" : "hover:bg-fill-hover"}`}
            onPress={() => {
              if (props.mayType()) props.onChoose(choice());
            }}
          >
            <Text class="min-w-[112px] shrink-0 text-fg-on-popover select-none">
              {choice().label}
            </Text>
            <Text class="min-w-0 flex-1 text-(--text-label) text-fg-subtle select-none">
              {choice().description}
            </Text>
            <If when={choice().current}>
              <Icon name="check" size="sm" />
            </If>
          </View>
        )}
      </Each>
      <If when={props.choices().moreCommand !== "" && props.mayType()}>
        <View class="mt-1 border-t border-line-overlay-divider pt-1">
          <View
            testID="chat-more-models"
            role="menuitem"
            focusable
            class={`${CHOICE} hover:bg-fill-hover`}
            onPress={() => props.onMore(props.choices().moreCommand)}
          >
            <Text class="text-fg-on-popover select-none">More models…</Text>
          </View>
        </View>
      </If>
    </>
  );
}
