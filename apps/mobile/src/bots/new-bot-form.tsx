// What the New Bot sheet shows (IOSBotNew board, decision 0245): the form, or the list behind one of its rows.
import type { BotAvatar as BotAvatarModel, BotRuntimeTarget } from "@sigo/bots/contract";
import { newBotMeans, type NewBotRuntimeChoice } from "@sigo/cloud-environments/headless";
import type { ModelSlotTarget } from "@sigo/model-access/contract";
import {
  chooseModel,
  chosenModel,
  newBotModelGroups,
  thinkingLevels,
  withEffort,
  type ModelOverview,
} from "@sigo/model-access/headless";
import type { ReactNode } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";

import type { AccountComputer } from "../inbox/account-inbox-feed.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import {
  BotAvatar,
  Button,
  Callout,
  Icon,
  Input,
  SettingsGroup,
  SettingsRow,
  sheetBodyListMaxHeight,
  SheetHeader,
  SheetScrollView,
} from "../ui/index.ts";
import { HomeText } from "./bot-home-parts.tsx";
import { choiceRow, ModelList, ModelMark, ThinkingList } from "./model-lists.tsx";

export type NewBotPage = "form" | "places" | "model" | "thinking";

const TITLES: Readonly<Record<NewBotPage, string>> = {
  form: "New Bot",
  places: "Computer",
  model: "Model",
  thinking: "Thinking",
};

export interface NewBotModels {
  /** Undefined until the computer has answered. */
  readonly overview: ModelOverview | undefined;
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly brain: ModelSlotTarget | undefined;
  readonly onChange: (brain: ModelSlotTarget) => void;
}

export interface NewBotFormProps {
  readonly page: NewBotPage;
  readonly onPage: (page: NewBotPage) => void;
  readonly draft: {
    readonly name: string;
    readonly avatar: BotAvatarModel;
    readonly onNameChange: (name: string) => void;
    readonly onSwapAvatar: () => void;
  };
  readonly place: {
    readonly runtime: BotRuntimeTarget;
    /** The person's own computers, and the chosen one. */
    readonly computers: readonly AccountComputer[];
    readonly computer: AccountComputer | undefined;
    readonly choice: NewBotRuntimeChoice;
    readonly onComputer: (id: string) => void;
    readonly onCloud: () => void;
  };
  /** Undefined where they are not known here: the Cloud computer, and a computer that is offline. */
  readonly models: NewBotModels | undefined;
  readonly submit: {
    readonly enabled: boolean;
    readonly pending: boolean;
    readonly error: string | undefined;
    readonly onSubmit: () => void;
  };
  readonly onClose: () => void;
  readonly onUpgrade?: (() => void) | undefined;
}

export function NewBotForm(props: NewBotFormProps) {
  const { page, onPage, onClose } = props;
  const maxHeight = sheetBodyListMaxHeight(useWindowDimensions().height);
  const back = () => onPage("form");
  return (
    <View testID="new-bot">
      {page === "form" ? (
        <SheetHeader
          title={TITLES.form}
          cancel={{ label: "Close", onPress: onClose, testID: "new-bot-close" }}
        />
      ) : (
        <SheetHeader
          title={TITLES[page]}
          onBack={back}
          rightIcon={{ icon: "close", label: "Close", onPress: onClose, testID: "new-bot-close" }}
        />
      )}
      <SheetScrollView
        key={page}
        underHeader
        style={{ maxHeight }}
        contentContainerClassName="gap-5 px-4 pb-3 pt-3"
      >
        <PageBody {...props} />
      </SheetScrollView>
    </View>
  );
}

function PageBody(props: NewBotFormProps): ReactNode {
  const { page, onPage, place, models } = props;
  const back = () => onPage("form");
  if (page === "places") return <PlaceList {...props} onChosen={back} />;
  if (page === "model" && models) {
    const { overview, brain, onChange } = models;
    const groups = newBotModelGroups(overview, brain);
    const computer = place.computer?.name ?? "this computer";
    return groups.length === 0 ? (
      <HomeText>
        {`Nothing on ${computer} can answer yet. Create the Bot now and choose a model later in its Settings.`}
      </HomeText>
    ) : (
      <ModelList
        groups={groups}
        computerLabel={computer}
        onSelect={(entry) => {
          onChange(chooseModel(overview, brain, entry));
          back();
        }}
      />
    );
  }
  const thinking = models && thinkingLevels(models.overview, models.brain);
  if (page === "thinking" && models?.brain && thinking) {
    const { brain, onChange } = models;
    return (
      <ThinkingList
        thinking={thinking}
        onSelect={(effort) => {
          onChange(withEffort(brain, effort));
          back();
        }}
      />
    );
  }
  return <Form {...props} />;
}

function Form({ draft, place, models, submit, onPage }: NewBotFormProps) {
  const { overview, brain } = models ?? {};
  const chosen = chosenModel(newBotModelGroups(overview, brain));
  const thinking = thinkingLevels(overview, brain);
  return (
    <>
      {submit.error !== undefined && (
        <Callout tone="destructive" alert testID="new-bot-error">
          {submit.error}
        </Callout>
      )}
      <View className="flex-row items-center gap-3.5">
        <Pressable
          testID="new-bot-shuffle-avatar"
          accessibilityRole="button"
          accessibilityLabel="Change avatar"
          hitSlop={8}
          onPress={draft.onSwapAvatar}
        >
          <BotAvatar seed={draft.avatar.seed} tone={draft.avatar.tone} size="lg" />
        </Pressable>
        <View className="min-w-0 flex-1">
          <Input
            testID="new-bot-name-input"
            accessibilityLabel="Name"
            value={draft.name}
            onChangeText={draft.onNameChange}
            placeholder="Name your Bot"
            returnKeyType="done"
            className="min-h-[52px] rounded-full bg-fill-regular px-4 text-title text-fg"
          />
        </View>
      </View>
      <SettingsGroup onSheet>
        {answeredRow({
          title: "Computer",
          id: "new-bot-place",
          value:
            place.runtime === "cloud"
              ? place.choice.cloud.title
              : (place.computer?.name ?? "Choose\u2026"),
          onPress: () => onPage("places"),
        })}
        {models &&
          answeredRow({
            title: "Model",
            id: "new-bot-model",
            mark: chosen && <ModelMark group={chosen.group} />,
            value: overview
              ? (chosen?.label ?? "Choose\u2026")
              : models.failed
                ? "Try again"
                : "Looking\u2026",
            onPress: overview ? () => onPage("model") : models.failed ? models.onRetry : undefined,
          })}
        {thinking &&
          answeredRow({
            title: "Thinking",
            id: "new-bot-thinking",
            value: thinking.valueName,
            onPress: () => onPage("thinking"),
          })}
      </SettingsGroup>
      <Text testID="new-bot-means" className="px-1 text-body text-fg-muted">
        {newBotMeans({
          name: draft.name,
          runtime: place.runtime,
          computer: place.computer,
          choice: place.choice,
          // Until the computer has answered, nothing is missing yet.
          ...(overview && { model: { means: chosen?.means } }),
        })}
      </Text>
      <Button
        full
        variant="primary"
        testID="new-bot-submit"
        disabled={!submit.enabled}
        loading={submit.pending}
        onPress={submit.onSubmit}
      >
        {submit.pending ? "Creating\u2026" : "Create Bot"}
      </Button>
    </>
  );
}

function PlaceList({
  place: { runtime, computers, computer, choice, onComputer, onCloud },
  onUpgrade,
  onChosen,
}: NewBotFormProps & { readonly onChosen: () => void }) {
  const { cloud } = choice;
  return (
    <>
      <View accessibilityRole="radiogroup" accessibilityLabel="Computer">
        <SettingsGroup onSheet>
          {computers.map(({ id, name, online }) =>
            choiceRow({
              id: `new-bot-computer-${id}`,
              name,
              line: online ? "While it is awake" : "Offline",
              disabled: !online,
              on: runtime === "local" && id === computer?.id,
              onSelect: () => {
                onComputer(id);
                onChosen();
              },
            }),
          )}
          {choiceRow({
            id: "new-bot-cloud",
            name: cloud.title,
            line: cloud.locked ? cloud.note : "Always on",
            disabled: cloud.locked,
            on: runtime === "cloud",
            onSelect: () => {
              onCloud();
              onChosen();
            },
          })}
        </SettingsGroup>
      </View>
      {cloud.upgradeLabel !== undefined && onUpgrade && (
        <Button full variant="secondary" testID="new-bot-upgrade-link" onPress={onUpgrade}>
          {cloud.upgradeLabel}
        </Button>
      )}
    </>
  );
}

/** A question of New Bot with its answer. A `SettingsRow` and no component, so the group knows its last row. */
function answeredRow({
  title,
  id,
  value,
  mark,
  onPress,
}: {
  readonly title: string;
  readonly id: string;
  readonly value: string;
  readonly mark?: ReactNode;
  readonly onPress: (() => void) | undefined;
}) {
  return (
    <SettingsRow
      key={id}
      testID={id}
      accessibilityRole="button"
      accessibilityLabel={`${title}: ${value}`}
      label={title}
      control={<Answer value={value} mark={mark} opens={onPress !== undefined} />}
      {...(onPress && { onPress })}
    />
  );
}

function Answer({
  value,
  mark,
  opens,
}: {
  readonly value: string;
  readonly mark: ReactNode;
  readonly opens: boolean;
}) {
  const colors = useThemeColors();
  return (
    <View className="flex-row items-center gap-1.5">
      {mark}
      <Text numberOfLines={1} className="max-w-[200px] text-title text-fg-muted">
        {value}
      </Text>
      {opens && (
        <Icon accessible={false} name="chevron-forward" size={17} color={colors.fgSubtle} />
      )}
    </View>
  );
}
