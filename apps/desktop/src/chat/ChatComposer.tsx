import { type Accessor, signal, Text, View } from "nsh";
import { Input } from "nsh/base";

import type { ChatFontMetrics, ChatVisualTokens } from "./tokens.ts";
import type { AgentConfigOptionVm, PlanTaskVm } from "./types.ts";

export interface ChatComposerProps {
  readonly agentName: Accessor<string>;
  readonly composerState: Accessor<string>;
  readonly streaming: Accessor<boolean>;
  readonly sending: Accessor<boolean>;
  readonly draft: Accessor<string>;
  readonly draftConflict: Accessor<string | null>;
  readonly needsTerminalMessage: Accessor<string | null>;
  readonly activePlan: Accessor<readonly PlanTaskVm[]>;
  readonly configOptions: Accessor<readonly AgentConfigOptionVm[]>;
  readonly tokens: Accessor<ChatVisualTokens>;
  readonly fonts: Accessor<ChatFontMetrics>;
  readonly onDraftChange: (value: string) => void;
  readonly onSend: (replaceDraft: boolean) => void;
  readonly onDismissDraftConflict: () => void;
  readonly onStop: () => void;
  readonly onSelectConfig: (configId: string, value: string) => void;
  readonly onOpenTerminal: () => void;
}

/**
 * Native Chat composer matching `ChatComposer.dc.html`, `ChatAgentSettings.dc.html`,
 * `ChatTextSize.dc.html`, and ADR-0086 (`Needs the terminal`, `Has draft` / `Replace and send`).
 */
export function ChatComposer(props: ChatComposerProps) {
  const openMenuId = signal<string | null>(null);
  const planExpanded = signal(false);

  const canSend = () => {
    const state = props.composerState();
    return (
      props.draft().trim().length > 0 &&
      !props.sending() &&
      (state === "ready" || state === "streaming")
    );
  };

  return (
    <View testID="chat-composer-container" class="gap-1.5 px-3 pb-2 pt-1">
      {/* Pinned active task board (`ChatThread.dc.html`) */}
      {() => {
        const tasks = props.activePlan();
        if (tasks.length === 0) return null;
        const t = props.tokens();
        const f = props.fonts();
        const doneCount = tasks.filter((task) => task.status === "completed").length;
        const currentTask = tasks.find((task) => task.status === "in_progress");
        const expanded = planExpanded();
        return (
          <View
            testID="chat-plan-board"
            class="gap-1 rounded-md px-3 py-1.5"
            style={{
              backgroundColor: t.surfaceCard,
              borderWidth: 1,
              borderColor: t.lineHair,
              borderRadius: t.radiusRow,
            }}
          >
            <View
              role="button"
              class="flex-row items-center justify-between"
              onPress={() => planExpanded.set(!expanded)}
            >
              <Text style={{ color: t.fg, fontSize: f.secondaryPx }}>
                {currentTask
                  ? `Tasks ${doneCount}/${tasks.length} · ${currentTask.activeLabel ?? currentTask.text}`
                  : `Tasks ${doneCount}/${tasks.length}`}
              </Text>
              <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>
                {expanded ? "Fold" : "Show"}
              </Text>
            </View>
            {expanded ? (
              <View class="gap-1 pt-1">
                {tasks.map((task) => (
                  <Text
                    style={{
                      color: task.status === "completed" ? t.statusDone : t.fgMuted,
                      fontSize: f.secondaryPx,
                    }}
                  >
                    {`[${task.status}] ${task.text}`}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>
        );
      }}

      {/* Needs the terminal banner (ADR-0086) */}
      {() => {
        const message = props.needsTerminalMessage();
        if (!message) return null;
        const t = props.tokens();
        const f = props.fonts();
        return (
          <View
            testID="chat-needs-terminal-banner"
            class="flex-row items-center justify-between gap-2 rounded-md px-3 py-2"
            style={{
              backgroundColor: t.surfaceCard,
              borderWidth: 1,
              borderColor: t.statusAttention,
              borderRadius: t.radiusRow,
            }}
          >
            <Text class="flex-1" style={{ color: t.statusAttention, fontSize: f.secondaryPx }}>
              {`Needs the terminal: ${message}`}
            </Text>
            <View
              testID="chat-needs-terminal-open"
              role="button"
              class="rounded px-2.5 py-1"
              style={{ backgroundColor: t.fillPrimary, borderRadius: t.radiusRow }}
              onPress={props.onOpenTerminal}
            >
              <Text class="font-medium" style={{ color: t.fgOnPrimary, fontSize: f.secondaryPx }}>
                Open in terminal
              </Text>
            </View>
          </View>
        );
      }}

      {/* Has draft conflict bar (`Replace and send` or `Open terminal`, ADR-0086) */}
      {() => {
        const conflict = props.draftConflict();
        if (conflict === null) return null;
        const t = props.tokens();
        const f = props.fonts();
        return (
          <View
            testID="chat-draft-conflict-banner"
            class="flex-row items-center justify-between gap-2 rounded-md px-3 py-2"
            style={{
              backgroundColor: t.surfaceCard,
              borderWidth: 1,
              borderColor: t.statusAttention,
              borderRadius: t.radiusRow,
            }}
          >
            <Text class="flex-1" style={{ color: t.fg, fontSize: f.secondaryPx }}>
              {conflict.length > 0
                ? `Terminal input already has unsent text ("${conflict}").`
                : "Terminal input already has unsent text."}
            </Text>
            <View class="flex-row items-center gap-1.5">
              <View
                testID="chat-replace-and-send"
                role="button"
                class="rounded px-2.5 py-1"
                style={{ backgroundColor: t.fillPrimary, borderRadius: t.radiusRow }}
                onPress={() => props.onSend(true)}
              >
                <Text class="font-medium" style={{ color: t.fgOnPrimary, fontSize: f.secondaryPx }}>
                  Replace and send
                </Text>
              </View>
              <View
                testID="chat-draft-open-terminal"
                role="button"
                class="rounded px-2 py-1"
                style={{ backgroundColor: t.fillRegular, borderRadius: t.radiusRow }}
                onPress={props.onOpenTerminal}
              >
                <Text style={{ color: t.fg, fontSize: f.secondaryPx }}>Open terminal</Text>
              </View>
              <View
                role="button"
                class="rounded px-2 py-1"
                style={{ backgroundColor: t.fillRegular, borderRadius: t.radiusRow }}
                onPress={props.onDismissDraftConflict}
              >
                <Text style={{ color: t.fgMuted, fontSize: f.captionPx }}>Dismiss</Text>
              </View>
            </View>
          </View>
        );
      }}

      {/* Open agent settings popover menu (`ChatAgentSettings.dc.html`) */}
      {() => {
        const activeId = openMenuId();
        if (!activeId) return null;
        const option = props.configOptions().find((opt) => opt.id === activeId);
        if (!option) return null;
        const t = props.tokens();
        const f = props.fonts();
        return (
          <View
            testID={`chat-config-menu-${option.id}`}
            class="gap-1 rounded-md p-2"
            style={{
              backgroundColor: t.surfacePopover,
              borderWidth: 1,
              borderColor: t.line,
              borderRadius: t.radiusCard,
            }}
          >
            <Text class="font-medium" style={{ color: t.fgMuted, fontSize: f.captionPx }}>
              {option.name}
            </Text>
            {option.choices.map((choice) => {
              const selected = choice.value === option.value;
              return (
                <View
                  testID={`chat-config-choice-${option.id}-${choice.value}`}
                  role="button"
                  class="gap-0.5 rounded px-2 py-1"
                  style={{
                    backgroundColor: selected ? t.fillSelected : t.surfacePopover,
                    borderRadius: t.radiusRow,
                  }}
                  onPress={() => {
                    openMenuId.set(null);
                    props.onSelectConfig(option.id, choice.value);
                  }}
                >
                  <Text
                    style={{
                      color: choice.danger ? t.danger : t.fg,
                      fontSize: f.secondaryPx,
                    }}
                  >
                    {selected ? `${choice.name} (active)` : choice.name}
                  </Text>
                  {choice.description ? (
                    <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>
                      {choice.description}
                    </Text>
                  ) : null}
                </View>
              );
            })}
            {option.more ? (
              <View
                role="button"
                class="pt-1"
                style={{ borderTopWidth: 1, borderColor: t.lineHair }}
                onPress={() => {
                  openMenuId.set(null);
                  props.onOpenTerminal();
                }}
              >
                <Text style={{ color: t.fgMuted, fontSize: f.captionPx }}>{option.more.name}</Text>
              </View>
            ) : null}
            {option.note ? (
              <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>
                {props.streaming()
                  ? `Switches when ${props.agentName()} is idle · ${option.note}`
                  : option.note}
              </Text>
            ) : null}
          </View>
        );
      }}

      {/* One-line growing composer row (`ChatComposer.dc.html`, decision 0119 §1) */}
      <View
        class="flex-row items-center gap-2 rounded-lg px-2.5 py-1.5"
        style={{
          backgroundColor: props.tokens().surfaceFloat,
          borderWidth: 1,
          borderColor: props.tokens().line,
          borderRadius: props.tokens().radiusCard,
        }}
      >
        <Input
          testID="chat-composer-input"
          value={props.draft()}
          onChange={({ value }) => props.onDraftChange(value)}
          multiline
          submitBehavior="submit"
          onSubmit={() => {
            if (canSend()) props.onSend(false);
          }}
          placeholder={`Message ${props.agentName()}`}
          style={{
            flex: 1,
            minHeight: 34,
            maxHeight: 140,
            fontSize: props.fonts().bodyPx,
            color: props.tokens().fg,
            backgroundColor: props.tokens().surfaceFloat,
          }}
        />
        {() => {
          const t = props.tokens();
          const f = props.fonts();
          if (props.streaming()) {
            return (
              <View
                testID="chat-composer-stop"
                role="button"
                class="rounded px-3 py-1.5"
                style={{ backgroundColor: t.danger, borderRadius: t.radiusCapsule }}
                onPress={props.onStop}
              >
                <Text class="font-medium" style={{ color: t.fgOnPrimary, fontSize: f.secondaryPx }}>
                  Stop
                </Text>
              </View>
            );
          }
          const ready = canSend();
          return (
            <View
              testID="chat-composer-send"
              role="button"
              class="rounded px-3 py-1.5"
              style={{
                backgroundColor: ready ? t.fillPrimary : t.fillRegular,
                borderRadius: t.radiusCapsule,
              }}
              onPress={() => {
                if (ready) props.onSend(false);
              }}
            >
              <Text
                class="font-medium"
                style={{
                  color: ready ? t.fgOnPrimary : t.fgSubtle,
                  fontSize: f.secondaryPx,
                }}
              >
                {props.sending() ? "Sending..." : "Send"}
              </Text>
            </View>
          );
        }}
      </View>

      {/* Settings row under the composer (`ChatAgentSettings.dc.html`, `ChatTextSize.dc.html`) */}
      <View class="flex-row items-center justify-between gap-2 px-1">
        <View class="flex-row items-center gap-2">
          {() =>
            props.configOptions().map((opt) => (
              <View
                testID={`chat-config-trigger-${opt.id}`}
                role="button"
                class="rounded px-2 py-0.5"
                style={{
                  backgroundColor:
                    openMenuId() === opt.id
                      ? props.tokens().fillHover
                      : props.tokens().surfaceGround,
                  borderRadius: props.tokens().radiusRow,
                }}
                onPress={() => openMenuId.set(openMenuId() === opt.id ? null : opt.id)}
              >
                <Text style={{ color: props.tokens().fgMuted, fontSize: props.fonts().captionPx }}>
                  {`${opt.name}: ${opt.label ?? opt.value}`}
                </Text>
              </View>
            ))
          }
        </View>
        <Text
          testID="chat-text-size-status"
          style={{ color: props.tokens().fgSubtle, fontSize: props.fonts().captionPx }}
        >
          {() => `Font size ${props.fonts().bodyPx} px`}
        </Text>
      </View>
    </View>
  );
}
