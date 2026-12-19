import { type Accessor, Text, View } from "nsh";
import { DiffView, TextView } from "nsh/base";

import type { ChatFontMetrics, ChatVisualTokens } from "./tokens.ts";
import type { ChatRowVm } from "./types.ts";

function patchHeight(patch: string): number {
  const lines = patch.split("\n").length;
  return Math.min(280, Math.max(84, lines * 20 + 20));
}

export interface ChatRowViewProps {
  readonly row: Accessor<ChatRowVm>;
  readonly tokens: Accessor<ChatVisualTokens>;
  readonly fonts: Accessor<ChatFontMetrics>;
  readonly expandedIds: Accessor<ReadonlySet<string>>;
  readonly onToggleExpand: (rowId: string) => void;
  readonly onCopyText: (text: string, label: string) => void;
}

/**
 * Virtualized `<List>` row renderer for native Chat (`ChatThread`, `ChatBlocks`, `ChatToolRow`,
 * `ChatToolGroup`). Keeps zero per-row signals so NSH cell recycling stays O(viewport).
 */
export function ChatRowView(props: ChatRowViewProps) {
  const isExpanded = () => props.expandedIds().has(props.row().id);

  return (
    <View
      testID={`chat-row-${props.row().id}`}
      class="px-3 py-1.5"
      style={{ backgroundColor: props.tokens().surfaceGround }}
    >
      {() => {
        const current = props.row();
        const t = props.tokens();
        const f = props.fonts();

        if (current.kind === "divider") {
          return (
            <View
              testID={`chat-divider-${current.id}`}
              class="flex-row items-center justify-center py-2"
              style={{ borderBottomWidth: 1, borderColor: t.lineHair }}
            >
              <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>{current.title}</Text>
            </View>
          );
        }

        if (current.kind === "thinking") {
          const expanded = isExpanded();
          return (
            <View
              testID={`chat-thinking-${current.id}`}
              class="gap-1.5 rounded-md px-3 py-2"
              style={{
                backgroundColor: t.fillFaint,
                borderWidth: 1,
                borderColor: t.lineHair,
                borderRadius: t.radiusRow,
              }}
            >
              <View
                role="button"
                class="flex-row items-center justify-between"
                onPress={() => props.onToggleExpand(current.id)}
              >
                <Text style={{ color: t.fgMuted, fontSize: f.secondaryPx }}>
                  {current.streaming ? "Thinking..." : current.title || "Thought"}
                </Text>
                <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>
                  {expanded ? "Hide" : "Show"}
                </Text>
              </View>
              {expanded ? (
                <TextView
                  markdown={current.text}
                  options={{ streaming: current.streaming }}
                  selectable
                  codeBlockScrollbar={false}
                  styles={{
                    root: {
                      fontSize: f.secondaryPx,
                      lineHeight: Math.round(f.secondaryPx * 1.5),
                      color: t.fgMuted,
                    },
                  }}
                />
              ) : null}
            </View>
          );
        }

        if (current.kind === "tool_group") {
          const expanded = isExpanded();
          return (
            <View
              testID={`chat-tool-group-${current.id}`}
              class="gap-1.5 rounded-md px-3 py-2"
              style={{
                backgroundColor: t.surfaceCard,
                borderWidth: 1,
                borderColor: current.failedCount > 0 ? t.danger : t.lineHair,
                borderRadius: t.radiusRow,
              }}
            >
              <View
                testID={`chat-tool-group-toggle-${current.id}`}
                role="button"
                class="flex-row items-center justify-between gap-2"
                onPress={() => props.onToggleExpand(current.id)}
              >
                <View class="flex-row items-center gap-2">
                  <Text style={{ color: t.fg, fontSize: f.secondaryPx }}>{current.title}</Text>
                  {current.failedCount > 0 ? (
                    <Text style={{ color: t.danger, fontSize: f.captionPx }}>
                      {`(${current.failedCount} failed)`}
                    </Text>
                  ) : null}
                  {current.status === "running" && current.what.length > 0 ? (
                    <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>{current.what}</Text>
                  ) : null}
                </View>
                <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>
                  {expanded ? "Collapse" : "Expand"}
                </Text>
              </View>
              {expanded ? (
                <View class="gap-1 pt-1" style={{ borderTopWidth: 1, borderColor: t.lineHair }}>
                  {current.groupedTools.map((tool) => (
                    <View class="flex-row items-center justify-between gap-2 py-0.5">
                      <Text style={{ color: t.fgMuted, fontSize: f.secondaryPx }}>
                        {tool.title}
                      </Text>
                      <Text
                        style={{
                          color: tool.status === "failed" ? t.danger : t.fgSubtle,
                          fontSize: f.captionPx,
                        }}
                      >
                        {tool.status === "failed" && tool.exitCode !== null
                          ? `Exit ${tool.exitCode}`
                          : tool.status}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          );
        }

        if (current.kind === "tool") {
          const expanded = isExpanded();
          return (
            <View
              testID={`chat-tool-row-${current.id}`}
              class="gap-2 rounded-md px-3 py-2"
              style={{
                backgroundColor: t.surfaceCard,
                borderWidth: 1,
                borderColor: current.status === "failed" ? t.danger : t.lineHair,
                borderRadius: t.radiusCard,
              }}
            >
              <View class="flex-row items-center justify-between gap-2">
                <View
                  role="button"
                  class="flex-1 flex-row items-center gap-2"
                  onPress={() => props.onToggleExpand(current.id)}
                >
                  <Text style={{ color: t.fg, fontSize: f.secondaryPx }}>{current.title}</Text>
                  {current.diffPatch !== null ? (
                    <View class="flex-row items-center gap-1">
                      <Text style={{ color: t.fgDiffAdded, fontSize: f.captionPx }}>
                        {`+${current.diffAdded}`}
                      </Text>
                      <Text style={{ color: t.fgDiffRemoved, fontSize: f.captionPx }}>
                        {`-${current.diffRemoved}`}
                      </Text>
                    </View>
                  ) : null}
                  {current.status === "failed" ? (
                    <Text style={{ color: t.danger, fontSize: f.captionPx }}>
                      {current.exitCode !== null ? `Exit ${current.exitCode}` : "Failed"}
                    </Text>
                  ) : null}
                </View>
                {current.diffPatch !== null || current.output.length > 0 ? (
                  <View
                    role="button"
                    class="rounded px-2 py-0.5"
                    style={{ backgroundColor: t.fillRegular }}
                    onPress={() =>
                      props.onCopyText(
                        current.diffPatch ?? current.output,
                        current.file ?? current.title,
                      )
                    }
                  >
                    <Text style={{ color: t.fgMuted, fontSize: f.captionPx }}>Copy</Text>
                  </View>
                ) : null}
              </View>

              {current.diffPatch !== null ? (
                <View
                  testID={`chat-diff-${current.id}`}
                  style={{
                    height: patchHeight(current.diffPatch),
                    borderRadius: t.radiusRow,
                    borderWidth: 1,
                    borderColor: t.lineHair,
                    backgroundColor: t.surfaceGround,
                  }}
                >
                  <DiffView
                    patch={current.diffPatch}
                    layout="unified"
                    indicators="classic"
                    style={{ flex: 1 }}
                  />
                </View>
              ) : null}

              {expanded && (current.text.length > 0 || current.output.length > 0) ? (
                <View
                  class="gap-1 rounded p-2"
                  style={{ backgroundColor: t.fillFaint, borderRadius: t.radiusRow }}
                >
                  {current.text.length > 0 ? (
                    <TextView
                      markdown={`\`\`\`\n${current.text}\n\`\`\``}
                      selectable
                      codeBlockScrollbar={false}
                      styles={{
                        root: { fontSize: f.secondaryPx, color: t.fgMuted },
                      }}
                    />
                  ) : null}
                  {current.output.length > 0 ? (
                    <TextView
                      markdown={`\`\`\`\n${current.output}\n\`\`\``}
                      selectable
                      codeBlockScrollbar={false}
                      styles={{
                        root: { fontSize: f.secondaryPx, color: t.fg },
                      }}
                    />
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        }

        const isUser = current.role === "user";
        return (
          <View
            testID={`chat-message-${current.id}`}
            class="gap-1.5 rounded-lg p-3"
            style={{
              backgroundColor: isUser ? t.fillSelected : t.surfaceCard,
              borderWidth: 1,
              borderColor: isUser ? t.line : t.lineHair,
              borderRadius: isUser ? t.radiusBubble : t.radiusCard,
            }}
          >
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2">
                <Text
                  class="font-medium"
                  style={{
                    color: isUser ? t.fg : t.fgMuted,
                    fontSize: f.captionPx,
                  }}
                >
                  {current.title}
                </Text>
                {current.streaming ? (
                  <Text style={{ color: t.statusAttention, fontSize: f.captionPx }}>Working</Text>
                ) : null}
              </View>
              {current.text.length > 0 ? (
                <View
                  testID={`chat-copy-row-${current.id}`}
                  role="button"
                  class="rounded px-2 py-0.5"
                  style={{ backgroundColor: t.fillRegular }}
                  onPress={() => props.onCopyText(current.text, current.title || "message")}
                >
                  <Text style={{ color: t.fgMuted, fontSize: f.captionPx }}>Copy</Text>
                </View>
              ) : null}
            </View>

            {current.text.length > 0 ? (
              <TextView
                markdown={current.text}
                options={{ streaming: current.streaming }}
                selectable
                codeBlockScrollbar={false}
                codeBlockActions={[{ id: "copy", label: "Copy code" }]}
                styles={{
                  root: {
                    fontSize: f.bodyPx,
                    lineHeight: f.bodyLineHeight,
                    color: t.fg,
                  },
                  code: { color: t.accent },
                  codeBlockCode: { color: t.fg },
                  link: { color: t.accent },
                }}
              />
            ) : null}
          </View>
        );
      }}
    </View>
  );
}
