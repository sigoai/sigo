// The rows of the model of a Bot, in New Bot and on its Model page (IOSBotNew and IOSBotChat boards, decision 0245):
// first whose model it is, then which one, then how long it thinks. Each opens a menu of the system.
import type { ModelSlotTarget } from "@sigo/model-access/contract";
import {
  chooseModel,
  keyLine,
  planLine,
  providerLabel,
  thinkingLevels,
  withEffort,
  type ModelGroup,
  type ModelOverview,
} from "@sigo/model-access/headless";
import { Text, View } from "react-native";

import { AgentMark, SettingsRow, Skeleton } from "../ui/index.ts";
import { ProviderMarkIcon } from "./add-provider/index.ts";

/** The row whose answer was changed. */
export type ModelRow = "provider" | "model" | "thinking";

/** They stand where the answers will be, so nothing moves when these come. */
const WAITING = [
  ["Provider", "w-[84px]"],
  ["Model", "w-[104px]"],
  ["Thinking", "w-[52px]"],
] as const;

export function waitingModelRows() {
  return WAITING.map(([label, width]) => (
    <SettingsRow
      key={label}
      label={label}
      control={<Skeleton className={`h-3.5 rounded-full ${width}`} />}
    />
  ));
}

/** The rows of a computer that did not say what it has. */
export function unknownModelRows() {
  return WAITING.map(([label]) => (
    <SettingsRow
      key={label}
      testID={`model-${label.toLowerCase()}`}
      label={label}
      control={<ModelText>Unknown</ModelText>}
    />
  ));
}

/** `SettingsRow`s and no component of their own, so the group knows which row is its last. */
export function modelRows({
  groups,
  overview,
  brain,
  saving,
  computerLabel,
  onChange,
}: {
  /** Whose models can be chosen, with the one in use. */
  readonly groups: readonly ModelGroup[];
  readonly overview: ModelOverview;
  readonly brain: ModelSlotTarget | undefined;
  readonly saving?: ModelRow | undefined;
  readonly computerLabel: string;
  readonly onChange: (brain: ModelSlotTarget, row: ModelRow) => void;
}) {
  const used = groups.find((group) => group.used);
  // Of a plan that cannot answer now only the plan itself is known.
  const entries = used && (used.credential || used.ready) ? used.entries : [];
  const thinking = thinkingLevels(overview, brain);
  return [
    groups.length === 0 ? (
      <SettingsRow
        key="provider"
        testID="model-provider"
        label="Provider"
        control={<ModelText>None ready</ModelText>}
      />
    ) : (
      <SettingsRow
        key="provider"
        testID="model-provider"
        label="Provider"
        {...(used &&
          !used.ready && {
            sub: <Text className="text-body text-danger">{stateLine(used, computerLabel)}</Text>,
          })}
        menu={{
          title: "Provider",
          testID: "model-provider-menu",
          options: groups.map((group) => ({ value: group.id, label: providerLabel(group) })),
          value: used?.id ?? "",
          displayValue: used?.name ?? "Choose\u2026",
          ...(used && { mark: <ModelMark group={used} /> }),
          busy: saving === "provider",
          onSelect: (id) => {
            const target = groups.find((group) => group.id === id)?.target;
            // What is in use already is not sent again.
            if (target && id !== used?.id) onChange(target, "provider");
          },
        }}
      />
    ),
    entries.length > 0 && (
      <SettingsRow
        key="model"
        testID="model-model"
        label="Model"
        menu={{
          title: "Model",
          testID: "model-model-menu",
          options: entries.map(({ value, name }) => ({ value, label: name })),
          value: entries.find(({ on }) => on)?.value ?? "",
          busy: saving === "model",
          onSelect: (value) => {
            const entry = entries.find((item) => item.value === value);
            if (entry && !entry.on) onChange(chooseModel(overview, brain, entry), "model");
          },
        }}
      />
    ),
    brain && thinking && (
      <SettingsRow
        key="thinking"
        testID="model-thinking"
        label="Thinking"
        menu={{
          title: "Thinking",
          testID: "model-thinking-menu",
          options: thinking.choices.map(({ value, name }) => ({ value, label: name })),
          value: thinking.value,
          displayValue: thinking.valueName,
          busy: saving === "thinking",
          onSelect: (effort) => {
            if (effort !== thinking.value) onChange(withEffort(brain, effort), "thinking");
          },
        }}
      />
    ),
  ];
}

/** Why it can or cannot answer. */
export function stateLine({ plan, credential }: ModelGroup, computerLabel: string): string {
  return (plan ? planLine(plan, computerLabel) : keyLine(credential)).text;
}

export function ModelMark({
  group: { plan, credential },
}: {
  readonly group: Pick<ModelGroup, "plan" | "credential">;
}) {
  if (plan) return <AgentMark agent={plan.codingPlan} />;
  return (
    <View className="w-6 items-center">
      {credential && <ProviderMarkIcon markId={credential.provider} size={20} />}
    </View>
  );
}

function ModelText({ children }: { readonly children: string }) {
  return <Text className="text-title text-fg-muted">{children}</Text>;
}
