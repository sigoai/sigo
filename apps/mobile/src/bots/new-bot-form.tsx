// What the New Bot sheet shows (IOSBotNew board, decision 0245): a name, and rows whose answers open menus of the system.
import type { BotAvatar as BotAvatarModel, BotRuntimeTarget } from "@sigo/bots/contract";
import { newBotMeans, type NewBotRuntimeChoice } from "@sigo/cloud-environments/headless";
import type { ModelSlotTarget } from "@sigo/model-access/contract";
import { chosenModel, newBotModelGroups, type ModelOverview } from "@sigo/model-access/headless";
import { Pressable, Text, useWindowDimensions, View } from "react-native";

import type { AccountComputer } from "../inbox/account-inbox-feed.ts";
import {
  BotAvatar,
  Button,
  Callout,
  Input,
  SettingsGroup,
  SettingsRow,
  sheetBodyListMaxHeight,
  SheetHeader,
  SheetScrollView,
  Spinner,
} from "../ui/index.ts";
import { modelRows, unknownModelRows, waitingModelRows } from "./model-rows.tsx";

export interface NewBotModels {
  /** Undefined until the computer has answered. */
  readonly overview: ModelOverview | undefined;
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly brain: ModelSlotTarget | undefined;
  readonly onChange: (brain: ModelSlotTarget) => void;
}

export interface NewBotFormProps {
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

export function NewBotForm({ draft, place, models, submit, onClose, onUpgrade }: NewBotFormProps) {
  const maxHeight = sheetBodyListMaxHeight(useWindowDimensions().height);
  return (
    <View testID="new-bot">
      <SheetHeader
        title="New Bot"
        cancel={{ label: "Close", onPress: onClose, testID: "new-bot-close" }}
      />
      <SheetScrollView
        underHeader
        style={{ maxHeight }}
        contentContainerClassName="gap-5 px-4 pb-3 pt-3"
      >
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
        <AnswerRows place={place} models={models} onUpgrade={onUpgrade} />
        <Means name={draft.name} place={place} models={models} />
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
      </SheetScrollView>
    </View>
  );
}

const CLOUD = "cloud";

/** Apart from the name, so that typing it does not draw the menus again. */
function AnswerRows({
  place: { runtime, computers, computer, choice, onComputer, onCloud },
  models,
  onUpgrade,
}: Pick<NewBotFormProps, "place" | "models" | "onUpgrade">) {
  const { cloud } = choice;
  // A menu cannot say why something cannot be chosen, so only what can be is in it, and the chosen one.
  const places = computers
    .filter(({ id, online }) => online || (runtime === "local" && id === computer?.id))
    .map(({ id, name, online }) => ({
      value: id,
      label: online ? name : `${name} \u00b7 Offline`,
    }));
  if (!cloud.locked) places.push({ value: CLOUD, label: cloud.title });
  else if (cloud.upgradeLabel !== undefined && onUpgrade)
    places.push({ value: CLOUD, label: `${cloud.title} \u00b7 ${cloud.upgradeLabel}` });
  const { overview, brain } = models ?? {};
  return (
    <SettingsGroup onSheet>
      <SettingsRow
        testID="new-bot-place"
        label="Computer"
        menu={{
          title: "Computer",
          testID: "new-bot-place-menu",
          options: places,
          value: runtime === "cloud" ? CLOUD : (computer?.id ?? ""),
          displayValue: runtime === "cloud" ? cloud.title : (computer?.name ?? "Choose\u2026"),
          onSelect: (id) => {
            if (id !== CLOUD) onComputer(id);
            else if (cloud.locked) onUpgrade?.();
            else onCloud();
          },
        }}
      />
      {models &&
        (overview
          ? modelRows({
              groups: newBotModelGroups(overview, brain),
              overview,
              brain,
              computerLabel: computer?.name ?? "this computer",
              onChange: models.onChange,
            })
          : models.failed
            ? unknownModelRows()
            : waitingModelRows())}
    </SettingsGroup>
  );
}

/** What the answers mean, or what is still awaited. As tall in each case, so the sheet does not move. */
function Means({
  name,
  place: { runtime, computer, choice },
  models,
}: Pick<NewBotFormProps, "place" | "models"> & { readonly name: string }) {
  const { overview, brain, failed = false } = models ?? {};
  const looking = models !== undefined && !overview && !failed;
  const on = computer?.name ?? "this computer";
  return (
    <View
      testID="new-bot-means"
      accessibilityLiveRegion="polite"
      className="min-h-[40px] flex-row items-center gap-2 px-1"
    >
      {looking && <Spinner tone="neutral" />}
      <Text className="min-w-0 flex-1 text-body text-fg-muted">
        {looking
          ? `Looking for models on ${on}\u2026`
          : models && !overview
            ? `${on} did not answer. You can create the Bot now.`
            : newBotMeans({
                name,
                runtime,
                computer,
                choice,
                ...(overview && {
                  model: { means: chosenModel(newBotModelGroups(overview, brain))?.means },
                }),
              })}
      </Text>
      {models && !overview && failed && (
        <Button variant="secondary" size="small" testID="new-bot-retry" onPress={models.onRetry}>
          Try again
        </Button>
      )}
    </View>
  );
}
