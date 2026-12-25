// The agent's own settings, for this conversation only, and its limits (IOSChat `settings` and `settingsModel`),
// behind `Model and limits` in the menu. A setting opens its choices in the same sheet.
import type { ChatState, ChatTerminal } from "@sigo/conversations/client";
import type { ChatChoice, ChatSetting } from "@sigo/daemon-protocol";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { SheetScrollView } from "../../infra/sheet/SheetScrollView.tsx";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { WorkingText } from "../../primitives/working-text/WorkingText.tsx";
import { SheetHeader } from "../sheet-header/SheetHeader.tsx";
import { ChatLimitsCard } from "./ChatLimitsCard.tsx";
import { useChatLook } from "./useChatLook.ts";

export function ChatSettingsSheet({
  chat,
  state,
  onClose,
}: {
  /** Without it, the settings only show. */
  readonly chat: ChatTerminal | undefined;
  readonly state: ChatState;
  readonly onClose: () => void;
}) {
  const [openedAt] = useState(() => Date.now());
  const [openId, setOpenId] = useState<string>();
  const { agentName, status, clock } = state;
  const { settings, limits, phase } = status;
  const setting = settings.find(({ id }) => id === openId);
  const note = [
    "Only for this conversation.",
    phase.case === "working" && `Changes when ${agentName} is done with this turn.`,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <View testID="chat-settings">
      <SheetHeader
        title={setting?.name ?? agentName}
        {...(setting && { onBack: () => setOpenId(undefined) })}
      />
      <SheetScrollView underHeader contentContainerClassName="px-[16px] pb-[24px] pt-[8px]">
        {setting && chat ? (
          <Choices
            key={setting.id}
            setting={setting}
            chat={chat}
            onChosen={() => setOpenId(undefined)}
            onClose={onClose}
          />
        ) : (
          settings.length > 0 && (
            <Group>
              {settings.map((item, index) => (
                <Row
                  key={item.id}
                  first={index === 0}
                  name={item.name}
                  value={item.waiting || item.value}
                  problem={item.problem}
                  onPress={() => setOpenId(item.id)}
                />
              ))}
            </Group>
          )
        )}
        {settings.length > 0 && (
          <Text className="mx-[18px] mt-[8px] text-body text-fg-muted">{note}</Text>
        )}
        {!setting && limits && (
          <View className={settings.length > 0 ? "mt-[20px]" : ""}>
            <ChatLimitsCard limits={limits} agentName={agentName} now={openedAt + clock} />
          </View>
        )}
      </SheetScrollView>
    </View>
  );
}

function Choices({
  setting,
  chat,
  onChosen,
  onClose,
}: {
  readonly setting: ChatSetting;
  readonly chat: ChatTerminal;
  readonly onChosen: () => void;
  readonly onClose: () => void;
}) {
  const [read, setRead] = useState<Awaited<ReturnType<ChatTerminal["readChoices"]>>>();
  const [choosing, setChoosing] = useState(false);
  const [problem, setProblem] = useState("");
  const { id } = setting;
  useEffect(() => {
    let shown = true;
    void chat.readChoices(id).then((answer) => shown && setRead(answer));
    return () => {
      shown = false;
    };
  }, [chat, id]);
  if (!read)
    return (
      <View className="min-h-[52px] justify-center px-[18px]">
        <WorkingText>Loading</WorkingText>
      </View>
    );
  const { choices, moreCommand, refusal } = read;

  function choose(choice: ChatChoice) {
    if (choosing) return;
    setChoosing(true);
    setProblem("");
    void chat.set(id, choice.id).then((refused) => {
      setChoosing(false);
      if (refused) setProblem(refused.text);
      else onChosen();
    });
  }

  const said = problem || refusal?.text;
  return (
    <>
      {(choices.length > 0 || moreCommand !== "") && (
        <Group choices>
          {choices.map((choice, index) => (
            <Row
              key={choice.id}
              first={index === 0}
              name={choice.label}
              line={choice.description}
              chosen={choice.current}
              onPress={() => choose(choice)}
            />
          ))}
          {moreCommand !== "" && (
            <Row
              first={choices.length === 0}
              name="More models"
              onPress={() => {
                // The agent's own list opens in the chat as its screen, with its keys.
                void chat.send({ text: moreCommand });
                onClose();
              }}
            />
          )}
        </Group>
      )}
      {said && (
        <Text accessibilityLiveRegion="polite" className="mx-[18px] mt-[8px] text-body text-danger">
          {said}
        </Text>
      )}
    </>
  );
}

function Group({
  choices = false,
  children,
}: {
  readonly choices?: boolean;
  readonly children: ReactNode;
}) {
  const { radius } = useChatLook();
  return (
    <View
      {...(choices && { accessibilityRole: "radiogroup" as const })}
      className={`overflow-hidden bg-fill-regular ${radius}`}
    >
      {children}
    </View>
  );
}

function Row({
  first,
  name,
  line = "",
  value = "",
  problem = "",
  chosen,
  onPress,
}: {
  readonly first: boolean;
  readonly name: string;
  readonly line?: string;
  readonly value?: string;
  readonly problem?: string;
  /** Given for a choice; without it the row opens something. */
  readonly chosen?: boolean;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  const second = problem || line;
  return (
    <Pressable
      accessibilityRole={chosen === undefined ? "button" : "radio"}
      accessibilityLabel={[name, value, second].filter(Boolean).join(", ")}
      {...(chosen !== undefined && { accessibilityState: { checked: chosen } })}
      onPress={onPress}
      className="active:bg-fill-selected"
    >
      {!first && <View className="mx-[18px] h-[0.5px] bg-line-hair" />}
      <View
        className={`flex-row items-center gap-[10px] py-[8px] pl-[18px] pr-[16px] ${second === "" ? "min-h-[52px]" : "min-h-[66px]"}`}
      >
        <View className="min-w-0 flex-1 gap-[1px]">
          <Text className="text-title text-fg">{name}</Text>
          {second !== "" && (
            <Text className={`text-body ${problem === "" ? "text-fg-muted" : "text-danger"}`}>
              {second}
            </Text>
          )}
        </View>
        {value !== "" && <Text className="shrink text-title text-fg-muted">{value}</Text>}
        {chosen === undefined ? (
          <Icon accessible={false} name="chevron-forward" size={16} color={colors.fgSubtle} />
        ) : (
          chosen && <Icon accessible={false} name="checkmark" size={20} color={colors.fg} />
        )}
      </View>
    </Pressable>
  );
}
