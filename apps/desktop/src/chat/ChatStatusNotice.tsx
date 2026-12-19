import { type Accessor, Text, View } from "nsh";

import { AgentMark, Button, Icon } from "../ui/index.ts";
import type { ChatContextVm } from "./types.ts";

export interface ChatStatusNoticeProps {
  readonly status: Accessor<string>;
  readonly agentName: Accessor<string>;
  readonly terminalLabel: Accessor<string>;
  readonly unavailableMessage: Accessor<string | null>;
  readonly lastError: Accessor<string | null>;
  readonly context?: Accessor<ChatContextVm | null>;
  readonly onInsertPrompt?: (prefix: "/" | "@") => void;
  readonly onRetry: () => void;
  readonly onSwitchToTerminal: () => void;
}

/**
 * Empty, loading, notStarted, unavailable, and error state views matching `ChatThread.dc.html`
 * (decisions 0119 & 0148, ADR-0086).
 */
export function ChatStatusNotice(props: ChatStatusNoticeProps) {
  return (
    <View class="flex-1 w-full max-w-[720px] self-center px-5 pb-4 pt-5">
      {() => {
        const currentStatus = props.status();

        // Bottom-aligned conversation skeleton (`status=loading`).
        if (currentStatus === "connecting" || currentStatus === "loading") {
          return (
            <View
              testID="chat-state-loading"
              role="status"
              accessibilityLabel="Loading conversation"
              class="flex-1 justify-end gap-3.5"
            >
              <View class="self-end w-[46%] h-[36px] rounded-(--radius-bubble) bg-fill-faint" />
              <View class="gap-2">
                <View class="w-[92%] h-[14px] rounded-(--radius-inner) bg-fill-faint" />
                <View class="w-[84%] h-[14px] rounded-(--radius-inner) bg-fill-faint" />
                <View class="w-[58%] h-[14px] rounded-(--radius-inner) bg-fill-faint" />
              </View>
              <View class="gap-1.5">
                <View class="w-[44%] h-[12px] rounded-(--radius-inner) bg-fill-faint" />
                <View class="w-[36%] h-[12px] rounded-(--radius-inner) bg-fill-faint" />
              </View>
              <View class="self-end w-[30%] h-[36px] rounded-(--radius-bubble) bg-fill-faint" />
              <View class="gap-2">
                <View class="w-[88%] h-[14px] rounded-(--radius-inner) bg-fill-faint" />
                <View class="w-[40%] h-[14px] rounded-(--radius-inner) bg-fill-faint" />
              </View>
            </View>
          );
        }

        // Flat bottom-aligned unavailable notice (`status=unavailable`).
        if (currentStatus === "unavailable") {
          return (
            <View class="flex-1 justify-end">
              <View
                testID="chat-state-unavailable"
                role="status"
                accessibilityLabel="Chat is not available for this terminal"
                class="gap-2 py-2"
              >
                <View class="flex-row items-center gap-2">
                  <Icon name="terminal" size="sm" tone="subtle" />
                  <Text class="text-(--text-body-lg) font-medium text-fg">
                    Chat is not available for this terminal
                  </Text>
                </View>
                <Text class="text-(--text-body) text-fg-muted">
                  {props.unavailableMessage() ??
                    "Chat is not available for this terminal. The terminal still works."}
                </Text>
                <View class="flex-row items-center gap-2 pt-0.5">
                  <Button
                    testID="chat-unavailable-open-terminal"
                    variant="secondary"
                    size="md"
                    label="Open in terminal"
                    accessibilityLabel="Open in terminal"
                    class="rounded-(--radius-capsule)"
                    onPress={props.onSwitchToTerminal}
                  />
                </View>
              </View>
            </View>
          );
        }

        // Flat bottom-aligned error notice (`status=error` / `ended`).
        if (currentStatus === "error" || currentStatus === "ended") {
          const detail = props.lastError();
          return (
            <View class="flex-1 justify-end">
              <View
                testID="chat-state-error"
                role="status"
                accessibilityLabel="Could not load this conversation"
                class="gap-2 py-2"
              >
                <View class="flex-row items-center gap-2">
                  <Icon name="alert-triangle" size="sm" tone="danger" />
                  <Text class="text-(--text-body-lg) font-medium text-fg">
                    Could not load this conversation
                  </Text>
                </View>
                <Text class="text-(--text-body) text-fg-muted">
                  Reading the transcript failed. The terminal is unaffected.
                </Text>
                {detail ? (
                  <View
                    testID="chat-error-detail"
                    class="rounded-(--radius-row) bg-fill-faint px-3 py-2"
                  >
                    <Text class="font-mono text-(--text-label) text-fg-subtle">{detail}</Text>
                  </View>
                ) : null}
                <View class="flex-row items-center gap-2 pt-0.5">
                  <Button
                    testID="chat-error-retry"
                    variant="primary"
                    size="md"
                    label="Try again"
                    accessibilityLabel="Try again"
                    class="rounded-(--radius-capsule)"
                    onPress={props.onRetry}
                  />
                  <Button
                    testID="chat-error-open-terminal"
                    variant="secondary"
                    size="md"
                    label="Open in terminal"
                    accessibilityLabel="Open in terminal"
                    class="rounded-(--radius-capsule)"
                    onPress={props.onSwitchToTerminal}
                  />
                </View>
              </View>
            </View>
          );
        }

        // Centered empty / notStarted welcome (`status=not_started` / `notStarted`, decision 0148).
        const ctx = props.context?.() ?? null;
        const agent = props.agentName();
        return (
          <View
            testID="chat-state-empty"
            role="status"
            accessibilityLabel="What should we work on?"
            class="flex-1 items-center justify-center gap-3 py-8"
          >
            <AgentMark agent={agent} fallback="agent" size="lg" />
            <View class="items-center gap-1.5">
              <Text class="text-(--text-headline) font-medium text-fg">
                What should we work on?
              </Text>
              <View class="flex-row flex-wrap items-center justify-center gap-3.5">
                <Text class="text-(--text-body) text-fg-subtle">{agent}</Text>
                {ctx && ctx.folderName.length > 0 ? (
                  <View class="flex-row items-center gap-1.5">
                    <Icon name="folder" size="xs" tone="subtle" />
                    <Text class="text-(--text-body) text-fg-subtle">{ctx.folderName}</Text>
                  </View>
                ) : null}
                {ctx && ctx.branch && ctx.branch.length > 0 ? (
                  <View class="flex-row items-center gap-1.5">
                    <Icon name="git-branch" size="xs" tone="subtle" />
                    <Text class="text-(--text-body) text-fg-subtle">{ctx.branch}</Text>
                  </View>
                ) : null}
              </View>
            </View>
            <View class="flex-row flex-wrap items-center justify-center gap-2 pt-1">
              <View
                testID="chat-hint-commands"
                role="button"
                accessibilityLabel="Insert / for commands and skills"
                class="flex-row items-center gap-1.5 rounded-(--radius-capsule) bg-fill-faint px-3 py-1.5 hover:bg-fill-hover cursor-default"
                onPress={() => props.onInsertPrompt?.("/")}
              >
                <Text class="font-mono text-(--text-label) font-medium text-fg-muted">/</Text>
                <Text class="text-(--text-body-sm) text-fg-muted">Commands and skills</Text>
              </View>
              <View
                testID="chat-hint-files"
                role="button"
                accessibilityLabel="Insert @ for files and folders"
                class="flex-row items-center gap-1.5 rounded-(--radius-capsule) bg-fill-faint px-3 py-1.5 hover:bg-fill-hover cursor-default"
                onPress={() => props.onInsertPrompt?.("@")}
              >
                <Text class="font-mono text-(--text-label) font-medium text-fg-muted">@</Text>
                <Text class="text-(--text-body-sm) text-fg-muted">Files and folders</Text>
              </View>
            </View>
          </View>
        );
      }}
    </View>
  );
}
