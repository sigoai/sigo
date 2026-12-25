// What the agent did between two messages (IOSChat `steps`): one quiet line that opens to a row per step, and a step
// that opens to its output, its change or its result. The Host daemon wrote every word (ADR-0102).
import type { ChatTerminal } from "@sigo/conversations/client";
import { useChatDetail } from "@sigo/conversations/headless";
import {
  ChatNoticeTone,
  ChatStepKind,
  type ChatAgent,
  type ChatDetail,
  type ChatNotice,
  type ChatStep,
  type ChatSteps,
} from "@sigo/daemon-protocol";
import { useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { useThemeColors } from "../../../platform/theme/useThemeColors.ts";
import { Icon } from "../../primitives/icon/Icon.tsx";
import { WorkingText } from "../../primitives/working-text/WorkingText.tsx";
import { ChatLines } from "./ChatLines.tsx";
import { ChatMarkdown } from "./ChatMarkdown.tsx";
import { useAfter } from "./useAfter.ts";

export interface ChatOpening {
  readonly chat: ChatTerminal | undefined;
  /** Shows the terminal's changes, at one file when given; omitted where the app has no such page. */
  readonly onOpenChanges?: ((file?: string) => void) | undefined;
}

/** A line that opens to what the computer has to show for `id`. `version` changes when there may be more of it. */
export function Opens({
  id,
  version,
  opens,
  label,
  className,
  children,
  ...opening
}: ChatOpening & {
  readonly id: string;
  readonly version: unknown;
  readonly opens: boolean;
  readonly label: string;
  readonly className: string;
  readonly children: (open: boolean) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (!opens) return <View className={className}>{children(false)}</View>;
  return (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        testID={`chat-open-${id}`}
        onPress={() => setOpen((before) => !before)}
        className={`active:opacity-70 ${className}`}
      >
        {children(open)}
      </Pressable>
      {open && <Opened id={id} version={version} {...opening} />}
    </View>
  );
}

function Opened({
  id,
  version,
  chat,
  onOpenChanges,
}: ChatOpening & { readonly id: string; readonly version: unknown }) {
  const { detail, failed, retry } = useChatDetail(chat, id, version);
  const slow = useAfter(300, detail ? undefined : id);
  if (detail) return <Detail detail={detail} chat={chat} onOpenChanges={onOpenChanges} />;
  if (failed)
    return (
      <View className="min-h-[44px] flex-row items-center gap-[12px]">
        <Text className="shrink text-body text-fg-muted">This did not load.</Text>
        <TextButton label="Try again" onPress={retry} />
      </View>
    );
  return slow ? (
    <View className="min-h-[44px] flex-row items-center">
      <WorkingText>Loading</WorkingText>
    </View>
  ) : null;
}

function Detail({ detail, chat, onOpenChanges }: ChatOpening & { readonly detail: ChatDetail }) {
  const { steps, lines, text, foot, file, diff } = detail;
  const showChange = diff && file !== "" && onOpenChanges ? () => onOpenChanges(file) : undefined;
  return (
    <View className="gap-[6px] pb-[6px]">
      {steps.length > 0 && (
        <View>
          {steps.map((step) => (
            <ChatStepRow key={step.id} step={step} chat={chat} onOpenChanges={onOpenChanges} />
          ))}
        </View>
      )}
      {lines.length > 0 && <ChatLines lines={lines} />}
      {text !== "" && <ChatMarkdown text={text} />}
      {(foot !== "" || showChange) && (
        <View className="flex-row flex-wrap items-center gap-x-[12px]">
          {foot !== "" && <Text className="shrink text-label text-fg-muted">{foot}</Text>}
          {showChange && <TextButton label="Show changes" onPress={showChange} />}
        </View>
      )}
    </View>
  );
}

export function TextButton({
  label,
  onPress,
}: {
  readonly label: string;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      className="h-[44px] justify-center active:opacity-70"
    >
      <Text className="text-body font-medium text-fg">{label}</Text>
    </Pressable>
  );
}

function Chevron({ open }: { readonly open: boolean }) {
  const colors = useThemeColors();
  return (
    <Icon
      accessible={false}
      name={open ? "chevron-down" : "chevron-forward"}
      size={12}
      color={colors.fgMuted}
    />
  );
}

export function ChatStepsLine({
  id,
  steps,
  opens,
  ...opening
}: ChatOpening & {
  readonly id: string;
  readonly steps: ChatSteps;
  readonly opens: boolean;
}) {
  const { line, problem, step } = steps;
  if (step)
    return (
      <View className="-my-[10px]">
        <ChatStepRow step={step} {...opening} />
      </View>
    );
  return (
    <View className="-my-[10px]">
      <Opens
        id={id}
        version={steps}
        opens={opens}
        label={[line, problem].filter(Boolean).join(", ")}
        className="min-h-[44px] flex-row items-center gap-[6px]"
        {...opening}
      >
        {(open) => (
          <>
            <Text className="shrink text-body text-fg-muted">
              {line}
              {problem !== "" && <Text className="text-danger">{`  ${problem}`}</Text>}
            </Text>
            {opens && <Chevron open={open} />}
          </>
        )}
      </Opens>
    </View>
  );
}

function ChatStepRow({ step, ...opening }: ChatOpening & { readonly step: ChatStep }) {
  const { id, kind, verb, subject, note, problem, added, removed, opens } = step;
  const counts = added > 0 || removed > 0 ? `+${added} \u2212${removed}` : "";
  return (
    <Opens
      id={id}
      version={step}
      opens={opens}
      label={[verb, subject, problem || counts || note].filter(Boolean).join(" ")}
      className="min-h-[44px] flex-row items-center gap-[8px]"
      {...opening}
    >
      {() => (
        <>
          <Text className={`text-body text-fg-muted ${subject === "" ? "shrink" : ""}`}>
            {verb}
          </Text>
          <Text
            numberOfLines={1}
            className={`min-w-0 flex-1 text-fg ${kind === ChatStepKind.COMMAND ? "font-mono text-[14px] leading-[20px]" : "text-body"}`}
          >
            {subject}
          </Text>
          <Text
            numberOfLines={1}
            className={`max-w-[45%] text-body tabular-nums ${problem === "" ? "text-fg-muted" : "text-danger"}`}
          >
            {problem || counts || note}
          </Text>
        </>
      )}
    </Opens>
  );
}

/** A subagent: who it is and its task, then what it does now or how it ended. */
export function ChatAgentRow({
  id,
  agent,
  opens,
  ...opening
}: ChatOpening & {
  readonly id: string;
  readonly agent: ChatAgent;
  readonly opens: boolean;
}) {
  const { name, task, line } = agent;
  return (
    <Opens
      id={id}
      version={agent}
      opens={opens}
      label={[name, task, line].filter(Boolean).join(", ")}
      className="min-h-[44px] justify-center"
      {...opening}
    >
      {(open) => (
        <>
          <View className="flex-row items-center gap-[6px]">
            <Text numberOfLines={1} className="shrink text-body text-fg">
              <Text className="text-fg-muted">{`${name}  `}</Text>
              {task}
            </Text>
            {opens && <Chevron open={open} />}
          </View>
          {line !== "" && (
            <Text numberOfLines={1} className="text-body text-fg-muted">
              {line}
            </Text>
          )}
        </>
      )}
    </Opens>
  );
}

/** What the agent's program says itself. A divider is a line across: a compaction, a new conversation. */
export function ChatNoticeRow({
  id,
  notice,
  opens,
  ...opening
}: ChatOpening & {
  readonly id: string;
  readonly notice: ChatNotice;
  readonly opens: boolean;
}) {
  const { text, code, tone } = notice;
  const divider = tone === ChatNoticeTone.DIVIDER;
  return (
    <Opens
      id={id}
      version={notice}
      opens={opens}
      label={[text, code].filter(Boolean).join(" ")}
      className={`flex-row items-center gap-[6px] ${opens ? "min-h-[44px]" : ""}`}
      {...opening}
    >
      {(open) => (
        <>
          {divider && <View className="h-[0.5px] flex-1 bg-line-hair" />}
          <Text
            className={`shrink text-body ${tone === ChatNoticeTone.FAILED ? "text-danger" : "text-fg-muted"}`}
          >
            {text}
            {code !== "" && <Text className="font-mono text-[14px]">{` ${code}`}</Text>}
          </Text>
          {opens && <Chevron open={open} />}
          {divider && <View className="h-[0.5px] flex-1 bg-line-hair" />}
        </>
      )}
    </Opens>
  );
}
