import { type Accessor, Text, View } from "nsh";
import { DiffView } from "nsh/base";

import { Icon } from "../ui/index.ts";
import {
  formatDurationMs,
  formatToolVerb,
  sliceDiffPreview,
  summarizeToolGroup,
} from "./formatters.ts";
import type { ChatDetailMode, ChatRowVm, ChatToolCallRowVm } from "./types.ts";

function patchHeight(patch: string): number {
  const lines = patch.split("\n").length;
  return Math.min(280, Math.max(84, lines * 20 + 20));
}

export interface ChatToolRowProps {
  readonly row: Accessor<ChatRowVm>;
  readonly expandedIds: Accessor<ReadonlySet<string>>;
  readonly detailMode: Accessor<ChatDetailMode>;
  readonly onToggleExpand: (rowId: string) => void;
  readonly onCopyText: (text: string, label: string, rowId?: string) => void;
  readonly onOpenFile?: (path: string, diffPatch?: string | null) => void;
}

/**
 * Signal-free virtualized tool row renderer matching `ChatToolRow.dc.html` (decisions 0119,
 * 0148, 0150, 0151). Words first, 14/20 in `fg-subtle`, failure outcome in `danger`, 6-line
 * preview for closed edits, and full mono output surface when expanded or in Detailed mode.
 */
export function ChatToolRow(props: ChatToolRowProps) {
  return (
    <View>
      {() => {
        const current = props.row();
        const detailed = props.detailMode() === "detailed";
        const isExpanded = detailed || props.expandedIds().has(current.id);
        const isThinking = current.kind === "thinking" || current.toolKind === "thinking";
        const isRunning = current.status === "running" || current.streaming;
        const isFailed = current.status === "failed";
        const isInterrupted = current.status === "interrupted";
        const verb = formatToolVerb(
          isThinking ? "thinking" : current.toolKind,
          isRunning ? "running" : current.status,
          current.title,
        );
        const durationLabel = formatDurationMs(current.durationMs);
        const displayVerb =
          isThinking && !isRunning && durationLabel.length > 0
            ? `Thought for ${durationLabel}`
            : current.title.length > 0 && current.kind === "thinking"
              ? current.title
              : verb;

        const failLabel = isFailed
          ? current.exitCode !== null
            ? `Exit ${current.exitCode}`
            : "Failed"
          : "";
        const whatText = current.what || current.file || "";
        const hasCounts =
          current.toolKind === "edit" || current.diffAdded > 0 || current.diffRemoved > 0;

        // Closed edit shows first 6 changed lines without hunk headers (`ChatToolRow.dc.html`).
        const preview =
          !isExpanded && current.diffPatch !== null ? sliceDiffPreview(current.diffPatch, 6) : null;

        return (
          <View testID={`chat-tool-row-${current.id}`} class="gap-1.5">
            <View
              testID={`chat-tool-toggle-${current.id}`}
              role="button"
              accessibilityLabel={`${displayVerb} ${whatText}`.trim()}
              class="flex-row items-center gap-1.5 py-0.5 cursor-default"
              onPress={() => props.onToggleExpand(current.id)}
            >
              <Text
                class={
                  isExpanded
                    ? "text-(--text-body-lg) text-fg-muted"
                    : "text-(--text-body-lg) text-fg-subtle"
                }
              >
                {displayVerb}
              </Text>
              {whatText.length > 0 ? (
                <Text
                  class={
                    current.toolKind === "command"
                      ? "font-mono text-(--text-body) text-fg-subtle flex-1 truncate"
                      : "text-(--text-body-lg) text-fg-subtle flex-1 truncate"
                  }
                >
                  {whatText}
                </Text>
              ) : null}
              {isFailed ? <Text class="text-(--text-body-lg) text-danger">{failLabel}</Text> : null}
              {isInterrupted ? (
                <Text class="text-(--text-body-lg) text-fg-subtle">Interrupted</Text>
              ) : null}
              {hasCounts ? (
                <View class="flex-row items-center gap-1.5">
                  <Text class="text-(--text-body-sm) text-fg-diff-added">
                    {`+${current.diffAdded}`}
                  </Text>
                  <Text class="text-(--text-body-sm) text-fg-diff-removed">
                    {`-${current.diffRemoved}`}
                  </Text>
                </View>
              ) : null}
              {isRunning ? <Icon name="loader-2" size="xs" tone="subtle" /> : null}
              <Icon name={isExpanded ? "chevron-down" : "chevron-right"} size="xs" tone="subtle" />
            </View>

            {/* Closed edit 6-line preview */}
            {preview && preview.lines.length > 0 ? (
              <View
                testID={`chat-edit-preview-${current.id}`}
                class="rounded-(--radius-row) corner-squircle bg-surface-card border border-line-hair overflow-hidden"
              >
                <View class="py-1.5">
                  {preview.lines.map((line) => (
                    <View
                      class={
                        line.sign === "+"
                          ? "flex-row gap-2 px-3 bg-fill-diff-added"
                          : line.sign === "-"
                            ? "flex-row gap-2 px-3 bg-fill-diff-removed"
                            : "flex-row gap-2 px-3"
                      }
                    >
                      <Text
                        class={
                          line.sign === "+"
                            ? "font-mono text-(--text-label) text-fg-diff-added w-3"
                            : line.sign === "-"
                              ? "font-mono text-(--text-label) text-fg-diff-removed w-3"
                              : "font-mono text-(--text-label) text-fg-subtle w-3"
                        }
                      >
                        {line.sign}
                      </Text>
                      <Text class="font-mono text-(--text-label) text-fg flex-1 truncate">
                        {line.text}
                      </Text>
                    </View>
                  ))}
                </View>
                {preview.remaining > 0 ? (
                  <View
                    role="button"
                    accessibilityLabel={`Show ${preview.remaining} more lines`}
                    class="flex-row items-center gap-1 px-3 py-1.5 border-t border-line-hair hover:bg-fill-hover cursor-default"
                    onPress={() => props.onToggleExpand(current.id)}
                  >
                    <Text class="text-(--text-caption) font-medium text-accent">
                      {`Show ${preview.remaining} more lines`}
                    </Text>
                    <Icon name="chevron-down" size="xs" tone="accent" />
                  </View>
                ) : null}
              </View>
            ) : null}

            {/* Expanded thinking: quiet prose with hairline on left */}
            {isExpanded && isThinking && current.text.length > 0 ? (
              <View
                testID={`chat-thinking-body-${current.id}`}
                class="border-l border-line-hair pl-3 py-0.5 gap-1.5"
              >
                <Text class="text-(--text-body-sm) text-fg-muted">{current.text}</Text>
              </View>
            ) : null}

            {/* Expanded tool output / diff block */}
            {isExpanded && !isThinking ? (
              <View class="gap-1.5">
                {current.diffPatch !== null ? (
                  <View
                    testID={`chat-diff-${current.id}`}
                    class="rounded-(--radius-row) corner-squircle border border-line-hair bg-surface-card overflow-hidden"
                    style={{ height: patchHeight(current.diffPatch) }}
                  >
                    <DiffView
                      patch={current.diffPatch}
                      layout="unified"
                      indicators="classic"
                      style={{ flex: 1 }}
                    />
                  </View>
                ) : null}

                {current.diffPatch === null &&
                (current.text.length > 0 || current.output.length > 0) ? (
                  <View
                    testID={`chat-tool-output-${current.id}`}
                    class="rounded-(--radius-row) corner-squircle border border-line-hair bg-surface-card px-3 py-2 gap-1"
                  >
                    {current.text.length > 0 ? (
                      <Text class="font-mono text-(--text-label) text-fg-muted">
                        {current.toolKind === "command" ? `$ ${current.text}` : current.text}
                      </Text>
                    ) : null}
                    {current.output.length > 0 ? (
                      <Text class="font-mono text-(--text-label) text-fg">{current.output}</Text>
                    ) : null}
                  </View>
                ) : null}

                {/* Tool footer row */}
                <View class="flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-1.5">
                    {isFailed ? (
                      <Text class="text-(--text-caption) text-danger">{failLabel}</Text>
                    ) : current.exitCode !== null ? (
                      <Text class="text-(--text-caption) text-fg-subtle">
                        {`Exit ${current.exitCode}`}
                      </Text>
                    ) : null}
                    {durationLabel.length > 0 ? (
                      <Text class="text-(--text-caption) text-fg-subtle">
                        {`· ${durationLabel}`}
                      </Text>
                    ) : null}
                  </View>
                  <View class="flex-row items-center gap-2">
                    {current.file && props.onOpenFile ? (
                      <View
                        testID={`chat-tool-open-file-${current.id}`}
                        role="button"
                        accessibilityLabel={current.diffPatch !== null ? "Open diff" : "Open file"}
                        class="px-2 py-0.5 rounded-(--radius-capsule) hover:bg-fill-hover cursor-default"
                        onPress={() => {
                          if (current.file) {
                            props.onOpenFile?.(current.file, current.diffPatch);
                          }
                        }}
                      >
                        <Text class="text-(--text-caption) font-medium text-accent underline">
                          {current.diffPatch !== null ? "Open diff" : "Open file"}
                        </Text>
                      </View>
                    ) : null}
                    {current.diffPatch !== null || current.output.length > 0 ? (
                      <View
                        role="button"
                        accessibilityLabel="Copy tool output"
                        class="px-2 py-0.5 rounded-(--radius-capsule) hover:bg-fill-hover cursor-default"
                        onPress={() =>
                          props.onCopyText(
                            current.diffPatch ?? current.output,
                            current.file ?? current.title,
                            current.id,
                          )
                        }
                      >
                        <Text class="text-(--text-caption) text-fg-subtle">Copy</Text>
                      </View>
                    ) : null}
                  </View>
                </View>
              </View>
            ) : null}
          </View>
        );
      }}
    </View>
  );
}

export interface ChatToolGroupProps {
  readonly row: Accessor<ChatRowVm>;
  readonly expandedIds: Accessor<ReadonlySet<string>>;
  readonly detailMode: Accessor<ChatDetailMode>;
  readonly onToggleExpand: (rowId: string) => void;
  readonly onOpenFile?: (path: string, diffPatch?: string | null) => void;
}

function ToolGroupChildRow(props: {
  readonly tool: ChatToolCallRowVm;
  readonly detailed: boolean;
  readonly onOpenFile?: (path: string, diffPatch?: string | null) => void;
}) {
  const isRunning = props.tool.status === "running";
  const isFailed = props.tool.status === "failed";
  const verb = formatToolVerb(props.tool.toolKind, props.tool.status, props.tool.name);
  const what = props.tool.what || props.tool.file || props.tool.title;
  const failText = isFailed
    ? props.tool.exitCode !== null
      ? `Exit ${props.tool.exitCode}`
      : "Failed"
    : "";

  return (
    <View class="gap-1">
      <View
        {...(props.tool.file && props.onOpenFile ? { role: "button" as const } : {})}
        accessibilityLabel={`${verb} ${what}`.trim()}
        class="flex-row items-center gap-1.5 py-0.5"
        onPress={() => {
          if (props.tool.file && props.onOpenFile) {
            props.onOpenFile(props.tool.file, props.tool.diffPatch);
          }
        }}
      >
        <Text class="text-(--text-body-lg) text-fg-subtle">{verb}</Text>
        <Text
          class={
            props.tool.toolKind === "command"
              ? "font-mono text-(--text-body) text-fg-subtle flex-1 truncate"
              : "text-(--text-body-lg) text-fg-subtle flex-1 truncate"
          }
        >
          {what}
        </Text>
        {isFailed ? <Text class="text-(--text-body-lg) text-danger">{failText}</Text> : null}
        {isRunning ? <Icon name="loader-2" size="xs" tone="subtle" /> : null}
      </View>
      {props.detailed && (props.tool.text.length > 0 || props.tool.output.length > 0) ? (
        <View class="rounded-(--radius-row) corner-squircle border border-line-hair bg-surface-card px-2.5 py-1.5 gap-0.5">
          {props.tool.text.length > 0 ? (
            <Text class="font-mono text-(--text-caption) text-fg-muted">{props.tool.text}</Text>
          ) : null}
          {props.tool.output.length > 0 ? (
            <Text class="font-mono text-(--text-caption) text-fg">{props.tool.output}</Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/**
 * Signal-free collapsed tool group matching `ChatToolGroup.dc.html` (decisions 0101, 0148, 0150):
 * folds consecutive tool calls in-place into one quiet past-tense summary line with optional
 * `(N failed)` in danger, expanding 12px-indented child lines on click or in Detailed mode.
 */
export function ChatToolGroup(props: ChatToolGroupProps) {
  return (
    <View>
      {() => {
        const current = props.row();
        const detailed = props.detailMode() === "detailed";
        const isExpanded = detailed || props.expandedIds().has(current.id);
        const isRunning = current.status === "running";
        const summary =
          current.title.length > 0
            ? current.title
            : summarizeToolGroup(current.groupedTools, "Ran tools");

        return (
          <View testID={`chat-tool-group-${current.id}`} class="gap-1">
            <View
              testID={`chat-tool-group-toggle-${current.id}`}
              role="button"
              accessibilityLabel={`${summary}${current.failedCount > 0 ? `, ${current.failedCount} failed` : ""}`}
              class="flex-row items-center gap-1.5 py-0.5 cursor-default"
              onPress={() => props.onToggleExpand(current.id)}
            >
              <Text
                class={
                  isExpanded
                    ? "text-(--text-body-lg) text-fg-muted"
                    : "text-(--text-body-lg) text-fg-subtle"
                }
              >
                {summary}
              </Text>
              {isRunning && current.what.length > 0 ? (
                <Text class="font-mono text-(--text-body) text-fg-muted flex-1 truncate">
                  {current.what}
                </Text>
              ) : null}
              {current.failedCount > 0 ? (
                <Text class="text-(--text-body-lg) text-danger">
                  {`(${current.failedCount} failed)`}
                </Text>
              ) : null}
              {isRunning ? <Icon name="loader-2" size="xs" tone="subtle" /> : null}
              <Icon name={isExpanded ? "chevron-down" : "chevron-right"} size="xs" tone="subtle" />
            </View>

            {isExpanded && current.groupedTools.length > 0 ? (
              <View testID={`chat-tool-group-children-${current.id}`} class="pl-3 gap-1">
                {current.groupedTools.map((tool) => (
                  <ToolGroupChildRow
                    tool={tool}
                    detailed={detailed}
                    {...(props.onOpenFile !== undefined && { onOpenFile: props.onOpenFile })}
                  />
                ))}
              </View>
            ) : null}
          </View>
        );
      }}
    </View>
  );
}
