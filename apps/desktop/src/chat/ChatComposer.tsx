import { type Accessor, computed, type InputRef, type PasteEvent, signal, Text, View } from "nsh";
import { Input } from "nsh/base";

import type { OperationApprovalDecision, OperationApprovalVm } from "../inbox/index.ts";
import { Icon, Popover } from "../ui/index.ts";
import { MAX_IMAGE_BYTES } from "./chat-attachments.ts";
import { bindSuggestionField } from "./chat-suggestion.ts";
import type { ChatUsageVm } from "./chat-usage.ts";
import { ChatComposerAttachments } from "./ChatComposerAttachments.tsx";
import { ChatComposerBanners } from "./ChatComposerBanners.tsx";
import { ChatCompletionMenu, ChatComposerSettingsBar } from "./ChatComposerControls.tsx";
import { ChatNextStep } from "./ChatNextStep.tsx";
import type { ChatNoticeVm } from "./ChatNotice.tsx";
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
  readonly notice: Accessor<ChatNoticeVm | null>;
  readonly activePermission: Accessor<PermissionPromptVm | null>;
  readonly activeApproval?: Accessor<OperationApprovalVm | null>;
  readonly activePlan: Accessor<readonly PlanTaskVm[]>;
  readonly backgroundItems?: Accessor<readonly BackgroundWorkVm[]>;
  readonly configOptions: Accessor<readonly AgentConfigOptionVm[]>;
  readonly commands: Accessor<readonly SlashCommandVm[]>;
  readonly skills?: Accessor<readonly SlashCommandVm[]>;
  readonly fileCandidates?: Accessor<readonly string[]>;
  readonly attachments: Accessor<readonly ComposerAttachmentVm[]>;
  readonly detailMode: Accessor<ChatDetailMode>;
  /** What the agent used of its limits; null when it reported none (decision 0119). */
  readonly usage: Accessor<ChatUsageVm | null>;
  /** What the agent suggests sending next, for the empty field (decision 0127). */
  readonly suggestion: Accessor<string | null>;
  /** Starts with the usage card open, for fixtures. */
  readonly initialUsageOpen?: boolean;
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
  readonly onDismissNotice: () => void;
  readonly onStop: () => void;
  readonly onAnswerPermission: (entryId: string, keys: readonly string[], label: string) => void;
  readonly onDecideApproval?: (
    approval: OperationApprovalVm,
    decision: OperationApprovalDecision,
  ) => void;
  readonly onSelectConfig: (configId: string, value: string) => void;
  readonly onToggleDetailMode: () => void;
  readonly onAttachImage: () => void;
  /** Attaches the images of a paste; false when there are none, so the field takes its text. */
  readonly onPasteImages: (event: PasteEvent) => boolean;
  readonly onRemoveAttachment: (id: string) => void;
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
  const composing = signal(false);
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

  const field = signal<InputRef | undefined>(undefined);
  const suggestion = bindSuggestionField({
    suggestion: props.suggestion,
    draft: props.draft,
    focused,
    composing,
    field,
    onTake: props.onDraftChange,
  });
  const blank = () => props.draft().trim().length === 0 && props.attachments().length === 0;

  const canSend = () => {
    const state = props.composerState();
    return (
      !blank() &&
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
    () => props.attachments().filter((image) => image.reference === null).length,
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

      <ChatComposerBanners
        needsTerminalMessage={props.needsTerminalMessage}
        draftConflict={props.draftConflict}
        notice={props.notice}
        onReplaceAndSend={() => props.onSend(true)}
        onDismissDraftConflict={props.onDismissDraftConflict}
        onDismissNotice={props.onDismissNotice}
        onOpenTerminal={props.onOpenTerminal}
      />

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

          <ChatComposerAttachments
            attachments={props.attachments}
            onRemove={props.onRemoveAttachment}
          />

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
                    props.onAttachImage();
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
              accessibilityDescription={
                suggestion() === null ? "" : "Press Tab to use the suggestion"
              }
              value={props.draft()}
              onChange={({ value }) => {
                props.onDraftChange(value);
                completionIndex.set(0);
              }}
              ref={(node: InputRef) => field.set(node)}
              // The field must not type the name of a file copied in Finder.
              pasteBehavior="report"
              pasteMaxSize={MAX_IMAGE_BYTES}
              onPaste={(event) => {
                if (!props.onPasteImages(event)) field()?.insertText(event.text);
              }}
              onFocus={() => focused.set(true)}
              onBlur={() => focused.set(false)}
              onCompositionChange={(event) => composing.set(event.composing)}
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
                hasPendingRequest()
                  ? "Pick an option to continue"
                  : (suggestion() ?? `Message ${props.agentName()}`)
              }
              class="flex-1 min-h-[28px] max-h-[192px] px-1 py-1 text-(--text-body-xl) text-fg bg-transparent"
            />

            {() => {
              // A message on its way leaves nothing to send, so the turn can be stopped meanwhile.
              if (props.streaming() && (blank() || props.sending())) {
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
          sendWaiting={props.sending}
          usage={props.usage}
          {...(props.initialUsageOpen !== undefined && {
            initialUsageOpen: props.initialUsageOpen,
          })}
          onSelectConfig={props.onSelectConfig}
          onToggleDetailMode={props.onToggleDetailMode}
          onOpenTerminal={props.onOpenTerminal}
        />
      </View>
    </View>
  );
}
