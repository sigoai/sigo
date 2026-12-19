import { type Accessor, Text, View } from "nsh";
import { DiffView } from "nsh/base";

import type { ChatFontMetrics, ChatVisualTokens } from "./tokens.ts";
import type { PermissionPromptVm } from "./types.ts";

function patchHeight(patch: string): number {
  const lines = patch.split("\n").length;
  return Math.min(220, Math.max(80, lines * 20 + 20));
}

export interface ChatPermissionCardProps {
  readonly permission: Accessor<PermissionPromptVm | null>;
  readonly answering: Accessor<boolean>;
  readonly tokens: Accessor<ChatVisualTokens>;
  readonly fonts: Accessor<ChatFontMetrics>;
  readonly onAnswer: (entryId: string, keys: readonly string[], label: string) => void;
  readonly onOpenTerminal: () => void;
}

/**
 * Interactive permission and question card (`RequestCard.dc.html`, ADR-0086, decision 0119 §6).
 * Routes answers through hybrid `InboxService/ReplyInbox` or `ConversationsService::AnswerQuestion`.
 */
export function ChatPermissionCard(props: ChatPermissionCardProps) {
  return (
    <View>
      {() => {
        const perm = props.permission();
        if (!perm) return null;
        const t = props.tokens();
        const f = props.fonts();
        const isAnswering = props.answering();

        return (
          <View
            testID="chat-permission-card"
            class="mx-3 mb-2 gap-2 rounded-lg p-3"
            style={{
              backgroundColor: t.surfaceCard,
              borderWidth: 1,
              borderColor: perm.settled ? t.statusDone : t.statusAttention,
              borderRadius: t.radiusCard,
            }}
          >
            <View class="flex-row items-center justify-between gap-2">
              <Text
                class="font-medium"
                style={{
                  color: perm.settled ? t.statusDone : t.statusAttention,
                  fontSize: f.secondaryPx,
                }}
              >
                {perm.settled
                  ? `Permission answered: ${perm.settledLabel ?? "Done"}`
                  : `${perm.header ?? "Waiting for reply"} (Needs you)`}
              </Text>
              <Text style={{ color: t.fgSubtle, fontSize: f.captionPx }}>{perm.source}</Text>
            </View>

            <Text style={{ color: t.fg, fontSize: f.bodyPx }}>{perm.question}</Text>

            {perm.command ? (
              <View
                class="rounded p-2"
                style={{
                  backgroundColor: t.surfaceGround,
                  borderWidth: 1,
                  borderColor: t.lineHair,
                  borderRadius: t.radiusRow,
                }}
              >
                <Text style={{ color: t.fg, fontSize: f.secondaryPx }}>{perm.command}</Text>
              </View>
            ) : null}

            {perm.diffPatch ? (
              <View
                style={{
                  height: patchHeight(perm.diffPatch),
                  borderRadius: t.radiusRow,
                  borderWidth: 1,
                  borderColor: t.lineHair,
                  backgroundColor: t.surfaceGround,
                }}
              >
                <DiffView
                  patch={perm.diffPatch}
                  layout="unified"
                  indicators="classic"
                  style={{ flex: 1 }}
                />
              </View>
            ) : null}

            {!perm.settled ? (
              <View class="gap-1.5">
                {perm.multiple ? (
                  <View class="flex-row items-center justify-between gap-2">
                    <Text style={{ color: t.fgMuted, fontSize: f.secondaryPx }}>
                      Answer in the terminal to continue
                    </Text>
                    <View
                      role="button"
                      class="rounded px-3 py-1"
                      style={{ backgroundColor: t.fillPrimary, borderRadius: t.radiusRow }}
                      onPress={props.onOpenTerminal}
                    >
                      <Text style={{ color: t.fgOnPrimary, fontSize: f.secondaryPx }}>
                        Open in terminal
                      </Text>
                    </View>
                  </View>
                ) : (
                  <View class="flex-row flex-wrap gap-2">
                    {perm.options.map((opt) => (
                      <View
                        testID={`chat-perm-option-${opt.keys.join("-")}`}
                        role="button"
                        class="rounded px-3 py-1.5"
                        style={{
                          backgroundColor: isAnswering ? t.fillRegular : t.fillPrimary,
                          borderRadius: t.radiusRow,
                        }}
                        onPress={() => {
                          if (!isAnswering) {
                            props.onAnswer(perm.entryId, opt.keys, opt.label);
                          }
                        }}
                      >
                        <Text
                          class="font-medium"
                          style={{ color: t.fgOnPrimary, fontSize: f.secondaryPx }}
                        >
                          {opt.label}
                        </Text>
                        {opt.description ? (
                          <Text style={{ color: t.fgOnPrimary, fontSize: f.captionPx }}>
                            {opt.description}
                          </Text>
                        ) : null}
                      </View>
                    ))}
                    {perm.escapeKey ? (
                      <View
                        testID="chat-perm-cancel"
                        role="button"
                        class="rounded px-3 py-1.5"
                        style={{
                          backgroundColor: t.fillRegular,
                          borderWidth: 1,
                          borderColor: t.danger,
                          borderRadius: t.radiusRow,
                        }}
                        onPress={() => {
                          if (!isAnswering && perm.escapeKey) {
                            props.onAnswer(perm.entryId, [perm.escapeKey], "Cancel (Esc)");
                          }
                        }}
                      >
                        <Text style={{ color: t.danger, fontSize: f.secondaryPx }}>
                          Cancel (Esc)
                        </Text>
                      </View>
                    ) : null}
                    <View
                      testID="chat-perm-open-terminal"
                      role="button"
                      class="rounded px-3 py-1.5"
                      style={{ backgroundColor: t.fillRegular, borderRadius: t.radiusRow }}
                      onPress={props.onOpenTerminal}
                    >
                      <Text style={{ color: t.fgMuted, fontSize: f.secondaryPx }}>
                        Other reply...
                      </Text>
                    </View>
                  </View>
                )}
              </View>
            ) : null}
          </View>
        );
      }}
    </View>
  );
}
