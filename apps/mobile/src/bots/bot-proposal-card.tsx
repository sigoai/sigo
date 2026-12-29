// BotProposalCard, decision 0241. The approval includes the full job, its start and every grant.
import {
  formatApprovalCut,
  newBotLine,
  newBotStartLabel,
  type NewBotCard,
  reviewFields,
  type NewBotDecisionAnswer,
  type NewBotDecisionPayload,
} from "@sigo/bots/contract";
import { autoPickedCodingPlan, type CodingPlanReadiness } from "@sigo/model-access/contract";
import { formatRoutineTrigger } from "@sigo/routines/headless";
import { useState, type ReactNode } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";

import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { AgentMark, BotAvatar, ConnectorMark, Icon } from "../ui/index.ts";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import { Menu } from "../ui/patterns/menu/Menu.tsx";
import {
  CardActions,
  CardBlock,
  CardButton,
  CardProblem,
  CardSmallButton,
  CardSurface,
  CardTitle,
} from "../ui/patterns/review-card/cardParts.tsx";

interface Props {
  readonly proposal: NewBotDecisionPayload;
  readonly botName: string;
  readonly computer: string;
  readonly plans: readonly CodingPlanReadiness[];
  readonly pending: boolean;
  readonly checking?: boolean | undefined;
  readonly bare?: boolean | undefined;
  readonly offline: boolean;
  readonly problem?: string | undefined;
  readonly onAnswer: (answer: NewBotDecisionAnswer) => void;
}

export function BotProposalCard({
  proposal,
  botName,
  computer,
  plans,
  pending,
  checking = false,
  bare = true,
  offline,
  problem,
  onAnswer,
}: Props) {
  const { height, fontScale } = useWindowDimensions();
  const { strong } = useChatLook();
  const [expanded, setExpanded] = useState(false);
  const [choice, setChoice] = useState<string>();
  const { title, avatar, name, summary, start, uses, skills, responsibility, outsideText } =
    proposal;
  const review = reviewFields([{ label: "Its job", value: responsibility }], expanded);
  const job = review.fields[0];
  const ready = plans.filter((plan) => plan.readiness.state === "ready");
  const wanted = choice ?? proposal.modelId;
  const selected = wanted
    ? ready.find((plan) => plan.codingPlan === wanted)
    : autoPickedCodingPlan(ready);
  const modelId = wanted ?? selected?.codingPlan;
  const unavailable = plans.find((plan) => plan.codingPlan === wanted)?.displayName ?? wanted;
  const modelName =
    selected?.displayName ?? (unavailable ? `${unavailable} unavailable` : "None is ready");
  const off = offline || pending;
  const canCreate = !off && !checking && review.state === "ready";

  function create() {
    if (canCreate)
      onAnswer({
        decision: "create",
        ...(expanded && { fullTextOpened: true }),
        ...(modelId && { modelId }),
      });
  }

  const content = (
    <CardSurface label={title} place={bare ? "bottom" : "chat"} testID="bot-proposal-card">
      <View className="flex-row items-center gap-3.5">
        <BotAvatar {...avatar} />
        <View className="min-w-0 flex-1">
          <CardTitle>{title}</CardTitle>
          <Text className="text-body text-fg-muted">{summary}</Text>
        </View>
      </View>
      <View className="mt-3.5">
        <Row first label="Starts" value={newBotStartLabel(start, formatRoutineTrigger)} />
        {uses.map(({ connectorId, connectionId, service, account, level, signIn }) => {
          const permission = level === "read" ? "Read only" : "Read and write";
          const identity = account ? service + " " + account : service;
          const access = permission + (signIn ? " \u00b7 Sign in after creating" : "");
          return (
            <Row key={connectionId ?? connectorId} label="Uses" value={identity + " " + access}>
              <ConnectorMark mark={connectorId} size={18} />
              <Text className="min-w-0 flex-1 text-body text-fg">
                {identity} <Text className="text-fg-muted">{access}</Text>
              </Text>
            </Row>
          );
        })}
        {skills.length > 0 && (
          <Row label="Skills" value={skills.map((skill) => skill.name).join(", ")} />
        )}
        {checking ? (
          <Row label="Model" value={"Checking models\u2026"} />
        ) : ready.length > 0 ? (
          <Row label="Model">
            <ModelPicker
              plans={ready}
              modelId={modelId ?? ""}
              name={modelName}
              disabled={off}
              onSelect={setChoice}
            />
          </Row>
        ) : (
          <Row label="Model" value={`${modelName}. ${name} starts when it has one`} />
        )}
        <Row label="Computer" value={computer} />
      </View>
      <Text className="mt-3.5 text-body text-fg-muted">Its job</Text>
      <Text selectable className="mt-0.5 text-callout text-fg">
        {job?.text}
      </Text>
      {job && job.hidden > 0 && (
        <Text className={`mt-1 text-callout text-fg ${strong}`}>
          {formatApprovalCut(job.hidden)}
        </Text>
      )}
      {review.state === "closed" && (
        <>
          <CardSmallButton onPress={() => setExpanded(true)}>Show full text</CardSmallButton>
          <Text className="mt-3 text-body text-fg-muted">Show the full text to create it.</Text>
        </>
      )}
      {outsideText && (
        <Text className="mt-3 text-body text-fg-muted">
          {botName} had read text from outside Sigo before it wrote this. Check that it is what you
          asked for.
        </Text>
      )}
      {offline && (
        <CardBlock
          title="Computer offline"
          text={`You can create ${name} when ${computer} is back.`}
        />
      )}
      {problem && <CardProblem>{problem}</CardProblem>}
      <CardActions row={fontScale <= 1.3}>
        <CardButton
          tone="secondary"
          disabled={off}
          onPress={() => onAnswer({ decision: "not_now" })}
        >
          Not now
        </CardButton>
        <CardButton
          tone="primary"
          testID="bot-proposal-create"
          disabled={!canCreate}
          onPress={create}
        >
          {pending ? "Creating\u2026" : problem ? "Try again" : "Create"}
        </CardButton>
      </CardActions>
    </CardSurface>
  );
  if (!bare) return content;
  return (
    <ScrollView
      nestedScrollEnabled
      keyboardShouldPersistTaps="handled"
      className="grow-0"
      style={{ maxHeight: height * 0.64 }}
    >
      {content}
    </ScrollView>
  );
}

function Row({
  label,
  first = false,
  value,
  children,
}: {
  readonly label: string;
  readonly first?: boolean;
  readonly value?: string;
  readonly children?: ReactNode;
}) {
  const { fontScale } = useWindowDimensions();
  const stacked = fontScale > 1.3;
  return (
    <View
      accessible={value !== undefined}
      accessibilityLabel={value === undefined ? undefined : `${label}: ${value}`}
      className={`min-h-10 py-2 ${first ? "" : "border-t-[0.5px] border-line-hair"} ${stacked ? "gap-1" : "flex-row items-center gap-3"}`}
    >
      <Text accessible={false} className={`text-body text-fg-muted ${stacked ? "" : "w-[88px]"}`}>
        {label}
      </Text>
      <View className={`min-w-0 flex-row items-center gap-2 ${stacked ? "" : "flex-1"}`}>
        {children ?? <Text className="min-w-0 flex-1 text-body text-fg">{value}</Text>}
      </View>
    </View>
  );
}

function ModelPicker({
  modelId,
  name,
  plans,
  disabled,
  onSelect,
}: {
  readonly modelId: string;
  readonly name: string;
  readonly plans: readonly CodingPlanReadiness[];
  readonly disabled: boolean;
  readonly onSelect: (value: string) => void;
}) {
  const colors = useThemeColors();
  const { tap } = useChatLook();
  const trigger = (
    <View className={`min-w-0 flex-row items-center gap-2 ${tap}`}>
      <AgentMark agent={modelId} />
      <Text className="shrink text-body text-fg">{name}</Text>
      <Icon accessible={false} name="chevron-expand" size={12} color={colors.fg} />
    </View>
  );
  const label = `Model: ${name}`;
  if (disabled)
    return (
      <View accessible accessibilityLabel={label}>
        {trigger}
      </View>
    );
  return (
    <Menu
      testID="bot-proposal-model"
      title="Model"
      accessibilityLabel={label}
      value={modelId}
      options={plans.map((plan) => ({ value: plan.codingPlan, label: plan.displayName }))}
      onSelect={onSelect}
    >
      {trigger}
    </Menu>
  );
}

export function BotProposalLine({
  card,
  device,
  onOpenBot,
}: {
  readonly card: NewBotCard;
  readonly device: string;
  readonly onOpenBot: ((id: string) => void) | undefined;
}) {
  const colors = useThemeColors();
  const line = newBotLine(card, device, formatRoutineTrigger);
  if (!line) return null;
  const { answer } = card;
  if (answer?.decision !== "created" || !onOpenBot)
    return (
      <Text className="text-body text-fg-muted">
        {line.result} {line.note}
      </Text>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${line.result}, ${line.note}`}
      onPress={() => onOpenBot(answer.botId)}
      className="min-h-12 flex-row items-center gap-2 active:opacity-70"
    >
      <BotAvatar {...card.payload.avatar} size="sm" />
      <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-x-2 py-1.5">
        <Text className="max-w-full text-body font-medium text-fg-muted">{line.result}</Text>
        <Text
          className={`max-w-full text-body ${answer.needsSignIn ? "text-fg" : "text-fg-muted"}`}
        >
          {line.note}
        </Text>
      </View>
      {answer.needsSignIn && <View className="size-2 rounded-full bg-status-attention" />}
      <Icon accessible={false} name="chevron-forward" size={12} color={colors.fgSubtle} />
    </Pressable>
  );
}
