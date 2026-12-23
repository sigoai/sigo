import { type Accessor, computed, signal, Text, View } from "nsh";
import { Input } from "nsh/base";

import { Button, Icon, Popover } from "../ui/index.ts";
import { ChatCompletionMenu, ChatComposerSettingsBar } from "./ChatComposerControls.tsx";
import { ChatNextStep } from "./ChatNextStep.tsx";
import { ChatRequestCard } from "./ChatRequestCard.tsx";
import { ChatBackgroundStrip, ChatTaskBoard } from "./ChatTurnBlocks.tsx";
import {
  applyCompletion,
  type CompletionItem,
  detectCompletionTrigger,
  filterCompletions,
} from "./formatters.ts";
import type { NextStep } from "./next-step.ts";
import type {
  AgentConfigOptionVm,
  BackgroundWorkVm,
  ChatDetailMode,
  ComposerAttachmentVm,
  OperationApprovalVm,
  PermissionPromptVm,
  PlanTaskVm,
  SlashCommandVm,
} from "./types.ts";

export interface ChatComposerProps {
  readonly agentName: Accessor<string>;
  readonly composerState: Accessor<string>;
  readonly streaming: Accessor<boolean>;
  readonly sending: Accessor<boolean>;
  readonly answering: Accessor<boolean>;
  readonly draft: Accessor<string>;
  readonly draftConflict: Accessor<string | null>;
  readonly needsTerminalMessage: Accessor<string | null>;
  readonly activePermission: Accessor<PermissionPromptVm | null>;
  readonly activeApproval?: Accessor<OperationApprovalVm | null>;
  readonly activePlan: Accessor<readonly PlanTaskVm[]>;
  readonly backgroundItems?: Accessor<readonly BackgroundWorkVm[]>;
  readonly configOptions: Accessor<readonly AgentConfigOptionVm[]>;
  readonly commands: Accessor<readonly SlashCommandVm[]>;
  readonly skills?: Accessor<readonly SlashCommandVm[]>;
  readonly fileCandidates?: Accessor<readonly string[]>;
  readonly attachments?: Accessor<readonly ComposerAttachmentVm[]>;
  readonly detailMode: Accessor<ChatDetailMode>;
  /** What the row right above the message field offers (decision 0169). */
  readonly nextStep: Accessor<NextStep>;
  /** Whether this pane takes number and arrow keys while the message field has no focus. */
  readonly takesKeys: Accessor<boolean>;
  readonly nextName: Accessor<string>;
  readonly onDraftChange: (value: string) => void;
  readonly onSend: (replaceDraft: boolean) => void;
  /** Sends these words and leaves the draft alone. */
  readonly onSay: (words: string) => void;
  readonly onNext: () => void;
  readonly onHome: () => void;
  readonly onDismissDraftConflict: () => void;
  readonly onStop: () => void;
  readonly onAnswerPermission: (entryId: string, keys: readonly string[], label: string) => void;
  readonly onDecideApproval?: (requestId: string, decision: "approve" | "decline") => void;
  readonly onSelectConfig: (configId: string, value: string) => void;
  readonly onToggleDetailMode: () => void;
  readonly onAttachImage?: () => void;
  readonly onRemoveAttachment?: (id: string) => void;
  readonly onDismissBackground?: (id: string) => void;
  readonly onOpenTerminal: () => void;
}

/**
 * Floating 16px squircle Chat composer (`ChatComposer.dc.html`, `ChatThread.dc.html`,
 * Decision 0156).
 */
export function ChatComposer(props: ChatComposerProps) {
  const plusOpen = signal(false);
  const focused = signal(false);
  const planFoldOverride = signal<boolean | null>(null);
  const bgExpandOverride = signal<boolean | null>(null);
  const completionIndex = signal(0);

  const hasPendingRequest = computed(() => {
    const perm = props.activePermission();
    const appr = props.activeApproval?.() ?? null;
    return (perm !== null && !perm.settled) || (appr !== null && appr.state === "pending");
  });

  const planFolded = computed(() => {
    const manual = planFoldOverride();
    return manual !== null ? manual : hasPendingRequest();
  });

  const bgExpanded = computed(() => {
    const manual = bgExpandOverride();
    if (manual !== null) return manual;
    const items = props.backgroundItems?.() ?? [];
    return items.filter((b) => b.status === "running").length < 3;
  });

  const activeTrigger = computed(() => detectCompletionTrigger(props.draft()));
  const completions = computed<CompletionItem[]>(() =>
    filterCompletions(
      activeTrigger(),
      props.commands(),
      props.skills?.() ?? [],
      props.fileCandidates?.() ?? [],
    ),
  );

  const canSend = () => {
    const state = props.composerState();
    const hasDraft = props.draft().trim().length > 0;
    const hasAttachments = (props.attachments?.() ?? []).length > 0;
    return (
      (hasDraft || hasAttachments) &&
      !props.sending() &&
      (state === "ready" || state === "streaming" || state === "needs_permission")
    );
  };

  const handleSelectCompletion = (item: CompletionItem) => {
    const trigger = activeTrigger();
    if (!trigger) return;
    props.onDraftChange(applyCompletion(props.draft(), trigger, item));
    completionIndex.set(0);
  };

  const uploadingCount = computed(
    () => (props.attachments?.() ?? []).filter((a) => a.uploading).length,
  );

  const requestInBox = computed(
    () =>
      props.nextStep() !== "ask" &&
      (props.activePermission() !== null || (props.activeApproval?.() ?? null) !== null),
  );
  const keysWork = computed(() => props.takesKeys() && !focused());
  const request = () => (
    <ChatRequestCard
      permission={props.activePermission}
      {...(props.activeApproval !== undefined && { approval: props.activeApproval })}
      answering={props.answering}
      keysWork={keysWork}
      onAnswer={props.onAnswerPermission}
      {...(props.onDecideApproval !== undefined && { onDecideApproval: props.onDecideApproval })}
      onOpenTerminal={props.onOpenTerminal}
    />
  );

  return (
    <View testID="chat-composer-container" class="w-full max-w-[720px] self-center pb-1.5 pt-1">
      <ChatTaskBoard
        tasks={props.activePlan}
        folded={planFolded}
        onToggleFold={() => planFoldOverride.set(!planFolded())}
      />

      <ChatBackgroundStrip
        items={() => props.backgroundItems?.() ?? []}
        expanded={bgExpanded}
        onToggleExpand={() => bgExpandOverride.set(!bgExpanded())}
        {...(props.onDismissBackground !== undefined && {
          onDismiss: props.onDismissBackground,
        })}
      />

      {() => {
        const message = props.needsTerminalMessage();
        if (!message) return null;
        return (
          <View
            testID="chat-needs-terminal-banner"
            class="mx-3 mb-1.5 flex-row items-center justify-between gap-2 rounded-(--radius-row) corner-squircle border border-status-attention bg-surface-card px-3 py-2"
          >
            <Text class="flex-1 text-(--text-body) text-status-attention">
              {`Needs the terminal: ${message}`}
            </Text>
            <Button
              testID="chat-needs-terminal-open"
              variant="primary"
              size="sm"
              label="Open in terminal"
              accessibilityLabel="Open in terminal"
              onPress={props.onOpenTerminal}
            />
          </View>
        );
      }}

      {() => {
        const conflict = props.draftConflict();
        if (conflict === null) return null;
        return (
          <View
            testID="chat-draft-conflict-banner"
            class="mx-3 mb-1.5 flex-row items-center justify-between gap-2 rounded-(--radius-row) corner-squircle border border-status-attention bg-surface-card px-3 py-2"
          >
            <Text class="flex-1 text-(--text-body) text-fg">
              {conflict.length > 0
                ? `Terminal input already has unsent text ("${conflict}").`
                : "Terminal input already has unsent text."}
            </Text>
            <View class="flex-row items-center gap-1.5">
              <Button
                testID="chat-replace-and-send"
                variant="primary"
                size="sm"
                label="Replace and send"
                accessibilityLabel="Replace terminal draft and send"
                onPress={() => props.onSend(true)}
              />
              <Button
                testID="chat-draft-open-terminal"
                variant="secondary"
                size="sm"
                label="Open terminal"
                accessibilityLabel="Open in terminal"
                onPress={props.onOpenTerminal}
              />
              <Button
                variant="ghost"
                size="sm"
                label="Dismiss"
                accessibilityLabel="Dismiss draft conflict"
                onPress={props.onDismissDraftConflict}
              />
            </View>
          </View>
        );
      }}

      <ChatNextStep
        step={props.nextStep}
        request={request}
        nextName={props.nextName}
        disabled={props.sending}
        keysWork={keysWork}
        onSay={props.onSay}
        onNext={props.onNext}
        onHome={props.onHome}
      />

      <ChatCompletionMenu
        trigger={activeTrigger}
        items={completions}
        selectedIndex={completionIndex}
        onSelect={handleSelectCompletion}
      />

      <View class="mx-3 gap-1.5">
        <View
          testID="chat-composer-box"
          class={
            focused()
              ? "rounded-(--radius-panel) corner-squircle bg-surface-popover border border-line-well-focus p-2 gap-2"
              : "rounded-(--radius-panel) corner-squircle bg-surface-popover border border-line p-2 gap-2"
          }
        >
          {() => (requestInBox() ? request() : null)}

          {() => {
            const attached = props.attachments?.() ?? [];
            if (attached.length === 0) return null;
            return (
              <View
                testID="chat-composer-attachments"
                accessibilityLabel={`${attached.length} images attached`}
                class="flex-row flex-wrap gap-2 px-1 pt-0.5"
              >
                {attached.map((img) => (
                  <View class="relative w-[56px] h-[56px] rounded-(--radius-row) border border-line-hair bg-surface-ground items-center justify-center">
                    <Icon
                      name={img.uploading ? "loader-2" : "image"}
                      size="md"
                      tone={img.uploading ? "accent" : "muted"}
                    />
                    <Text class="text-(--text-caption) text-fg-subtle px-1 truncate">
                      {img.label}
                    </Text>
                    {props.onRemoveAttachment ? (
                      <View
                        testID={`chat-remove-attachment-${img.id}`}
                        role="button"
                        accessibilityLabel={`Remove ${img.label}`}
                        class="absolute -top-1 -right-1 w-[18px] h-[18px] items-center justify-center rounded-(--radius-capsule) bg-surface-popover border border-line-hair cursor-default"
                        onPress={() => props.onRemoveAttachment?.(img.id)}
                      >
                        <Icon name="x" size="xs" tone="muted" />
                      </View>
                    ) : null}
                  </View>
                ))}
              </View>
            );
          }}

          <View class="flex-row items-end gap-1">
            <Popover
              open={plusOpen()}
              placement="top"
              align="start"
              size="sm"
              testID="chat-plus-popover"
              onOpenChange={({ open }) => plusOpen.set(open)}
              trigger={
                <View
                  testID="chat-composer-plus"
                  role="button"
                  accessibilityLabel="Add image or file"
                  class={
                    plusOpen()
                      ? "w-[28px] h-[28px] my-0.5 items-center justify-center rounded-(--radius-capsule) bg-fill-hover cursor-default"
                      : "w-[28px] h-[28px] my-0.5 items-center justify-center rounded-(--radius-capsule) hover:bg-fill-hover cursor-default"
                  }
                  onPress={() => plusOpen.set(!plusOpen())}
                >
                  <Icon name="plus" size="sm" tone="muted" />
                </View>
              }
            >
              <View class="w-[216px] gap-0.5">
                <View
                  testID="chat-plus-attach-image"
                  role="menuitem"
                  accessibilityLabel="Attach image"
                  class="h-[32px] flex-row items-center gap-2 rounded-(--radius-row) px-2 hover:bg-fill-selected cursor-default"
                  onPress={() => {
                    plusOpen.set(false);
                    props.onAttachImage?.();
                  }}
                >
                  <Icon name="image" size="sm" tone="muted" />
                  <Text class="text-(--text-body-lg) text-fg flex-1">Attach image...</Text>
                </View>
                <View
                  testID="chat-plus-reference-file"
                  role="menuitem"
                  accessibilityLabel="Reference a file"
                  class="h-[32px] flex-row items-center gap-2 rounded-(--radius-row) px-2 hover:bg-fill-selected cursor-default"
                  onPress={() => {
                    plusOpen.set(false);
                    const cur = props.draft();
                    const sep = cur.length > 0 && !cur.endsWith(" ") ? " " : "";
                    props.onDraftChange(`${cur}${sep}@`);
                  }}
                >
                  <Icon name="file" size="sm" tone="muted" />
                  <Text class="text-(--text-body-lg) text-fg flex-1">Reference a file</Text>
                  <Text class="font-mono text-(--text-caption) text-fg-subtle">@</Text>
                </View>
              </View>
            </Popover>

            <Input
              testID="chat-composer-input"
              accessibilityLabel={`Message ${props.agentName()}`}
              value={props.draft()}
              onChange={({ value }) => {
                props.onDraftChange(value);
                completionIndex.set(0);
              }}
              onFocus={() => focused.set(true)}
              onBlur={() => focused.set(false)}
              multiline
              submitBehavior="submit"
              onSubmit={() => {
                const items = completions();
                if (items.length > 0) {
                  const chosen = items[Math.min(completionIndex(), items.length - 1)];
                  if (chosen) {
                    handleSelectCompletion(chosen);
                    return;
                  }
                }
                if (canSend()) props.onSend(false);
              }}
              placeholder={
                hasPendingRequest() ? "Pick an option to continue" : `Message ${props.agentName()}`
              }
              class="flex-1 min-h-[28px] max-h-[192px] px-1 py-1 text-(--text-body-xl) text-fg bg-transparent"
            />

            {() => {
              if (props.streaming() && props.draft().trim().length === 0) {
                return (
                  <View
                    testID="chat-composer-stop"
                    role="button"
                    accessibilityLabel="Stop turn"
                    class="w-[32px] h-[32px] items-center justify-center rounded-(--radius-capsule) bg-fill-primary hover:opacity-90 cursor-default"
                    onPress={props.onStop}
                  >
                    <Icon name="square" size="xs" tone="on-primary" />
                  </View>
                );
              }
              const ready = canSend();
              return (
                <View
                  testID="chat-composer-send"
                  role="button"
                  accessibilityLabel={props.sending() ? "Sending message" : "Send"}
                  class={
                    ready
                      ? "w-[32px] h-[32px] items-center justify-center rounded-(--radius-capsule) bg-fill-primary hover:opacity-90 cursor-default"
                      : "w-[32px] h-[32px] items-center justify-center rounded-(--radius-capsule) bg-fill-faint cursor-default"
                  }
                  onPress={() => {
                    if (ready) props.onSend(false);
                  }}
                >
                  <Icon name="arrow-up" size="sm" tone={ready ? "on-primary" : "subtle"} />
                </View>
              );
            }}
          </View>
        </View>

        <ChatComposerSettingsBar
          agentName={props.agentName}
          streaming={props.streaming}
          configOptions={props.configOptions}
          detailMode={props.detailMode}
          uploadingCount={uploadingCount}
          onSelectConfig={props.onSelectConfig}
          onToggleDetailMode={props.onToggleDetailMode}
          onOpenTerminal={props.onOpenTerminal}
        />
      </View>
    </View>
  );
}
