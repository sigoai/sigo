import { type Accessor, Text, View, type ViewRef } from "nsh";
import { DiffView } from "nsh/base";

import { bindOptionArrows } from "../shortcuts/answer-keys.ts";
import { Button, CapsuleButton, Icon } from "../ui/index.ts";
import { isShortRequest, isTerminalOnly, optionText } from "./next-step.ts";
import type { OperationApprovalVm, PermissionPromptVm } from "./types.ts";

function patchHeight(patch: string): number {
  const lines = patch.split("\n").length;
  return Math.min(200, Math.max(80, lines * 20 + 20));
}

export interface ChatRequestCardProps {
  readonly permission: Accessor<PermissionPromptVm | null>;
  readonly approval?: Accessor<OperationApprovalVm | null>;
  readonly answering: Accessor<boolean>;
  /** Whether number and arrow keys answer now. Keys are shown only while they work. */
  readonly keysWork: Accessor<boolean>;
  readonly onAnswer: (entryId: string, keys: readonly string[], label: string) => void;
  readonly onDecideApproval?: (requestId: string, decision: "approve" | "decline") => void;
  readonly onOpenTerminal: () => void;
}

/**
 * RequestCard (`RequestCard.dc.html`, decisions 0057, 0116, 0119, 0148, 0169, 0174, ADR-0086): a
 * question with short options sits right above the message field, any other inside its frame.
 *
 * Covers:
 * - Permission & question options (`requestMode=options|question`)
 * - Terminal-only fallback (`requestMode=terminal`)
 * - Settled / answered state (`settled=true`)
 * - Operation approvals (`approval`, `approval-expired`, `approval-unavailable`, `settled`) wired
 *   to `DecideOperationApproval` (SIGO-1102).
 */
export function ChatRequestCard(props: ChatRequestCardProps) {
  const options: ViewRef[] = [];
  bindOptionArrows({
    face: () => {
      const permission = props.permission();
      return JSON.stringify([permission?.entryId, permission?.question]);
    },
    enabled: () => props.keysWork() && props.permission()?.settled === false,
    options: () => options.slice(0, props.permission()?.options.length ?? 0),
  });
  return (
    <View>
      {() => {
        const approval = props.approval?.() ?? null;
        const perm = props.permission();
        const isBusy = props.answering();

        if (approval) {
          const isOpen = approval.state === "pending";
          const isExpired = approval.state === "expired";
          const isUnavailable = approval.state === "unavailable";
          const isSettled = approval.state === "approved" || approval.state === "declined";
          const headText = isExpired
            ? "Expired"
            : isUnavailable
              ? "Unavailable"
              : isSettled
                ? approval.state === "approved"
                  ? `Approved${approval.decidedBy ? ` on ${approval.decidedBy}` : ""}`
                  : `Declined${approval.decidedBy ? ` on ${approval.decidedBy}` : ""}`
                : "Approval required";

          return (
            <View
              testID="chat-approval-card"
              accessibilityLabel="Operation approval"
              class="rounded-(--radius-row) corner-squircle border border-line-hair bg-surface-card p-3 gap-2"
            >
              <View role="status" class="flex-row items-center gap-2">
                {isSettled ? (
                  <Icon
                    name="check-circle-2"
                    size="xs"
                    tone={approval.state === "approved" ? "done" : "subtle"}
                  />
                ) : null}
                <Text class="text-(--text-label) font-medium text-fg-subtle">{headText}</Text>
              </View>

              <Text class="text-(--text-body-xl) font-medium text-fg">{approval.action}</Text>

              <View class="gap-1 px-1">
                <View class="flex-row items-center gap-2">
                  <Text class="w-[62px] text-(--text-label) text-fg-muted">Agent</Text>
                  <Text class="text-(--text-label) text-fg">{approval.agent}</Text>
                </View>
                <View class="flex-row items-center gap-2">
                  <Text class="w-[62px] text-(--text-label) text-fg-muted">From</Text>
                  <Text class="text-(--text-label) text-fg">{approval.fromComputer}</Text>
                </View>
                <View class="flex-row items-center gap-2">
                  <Text class="w-[62px] text-(--text-label) text-fg-muted">Target</Text>
                  <Text class="text-(--text-label) text-fg">{approval.targetComputer}</Text>
                </View>
              </View>

              {isOpen ? (
                <View
                  accessibilityLabel="Approval decision"
                  class="flex-row items-center justify-end gap-2 pt-1"
                >
                  <Button
                    testID="chat-approval-decline"
                    variant="secondary"
                    size="md"
                    disabled={isBusy}
                    label="Decline"
                    accessibilityLabel="Decline operation approval"
                    class="rounded-(--radius-capsule)"
                    onPress={() => props.onDecideApproval?.(approval.id, "decline")}
                  />
                  <Button
                    testID="chat-approval-approve"
                    variant="primary"
                    size="md"
                    disabled={isBusy}
                    label="Approve"
                    accessibilityLabel="Approve operation approval"
                    class="rounded-(--radius-capsule)"
                    onPress={() => props.onDecideApproval?.(approval.id, "approve")}
                  />
                </View>
              ) : null}

              {isUnavailable ? (
                <Text class="text-(--text-label) text-fg-subtle px-1">
                  Ask the agent to submit another Request.
                </Text>
              ) : null}
            </View>
          );
        }

        if (!perm) return null;

        // Settled state (`settled=true`): neutral surface, check-circle icon, muted question.
        if (perm.settled) {
          return (
            <View
              testID="chat-permission-card"
              accessibilityLabel="Answered"
              class="gap-1.5 px-1 py-1"
            >
              <View role="status" class="flex-row items-center gap-1.5">
                <Icon name="check-circle-2" size="xs" tone="done" />
                <Text class="text-(--text-label) text-fg-muted">
                  {`Permission answered: ${perm.settledLabel ?? "Done"}`}
                </Text>
              </View>
              <Text class="text-(--text-body-xl) font-medium text-fg-subtle">{perm.question}</Text>
              {perm.settledLabel ? (
                <View class="flex-row items-center gap-2">
                  <View class="w-[20px] h-[20px] items-center justify-center rounded-(--radius-inner) bg-fill-faint">
                    <Icon name="check" size="xs" tone="done" />
                  </View>
                  <Text class="text-(--text-body-lg) text-fg">{perm.settledLabel}</Text>
                </View>
              ) : null}
            </View>
          );
        }

        const terminalOnly = isTerminalOnly(perm);
        const short = isShortRequest(perm);
        const waitedText = perm.waitedLabel
          ? perm.waitedLabel
          : perm.header && perm.header !== "Waiting for reply"
            ? `${perm.header} · Waiting for reply`
            : "Waiting for reply";

        return (
          <View
            testID="chat-permission-card"
            accessibilityLabel="Waiting for reply"
            class={short ? "gap-2" : "gap-2 px-1 py-1"}
          >
            {short ? null : (
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-(--text-label) font-medium text-fg-subtle">{waitedText}</Text>
                {perm.source.length > 0 ? (
                  <Text class="text-(--text-caption) text-fg-subtle">{perm.source}</Text>
                ) : null}
              </View>
            )}

            <Text class={`text-(--text-body-xl) font-medium text-fg ${short ? "px-1" : ""}`}>
              {perm.question}
            </Text>

            {perm.command ? (
              <View class="rounded-(--radius-row) border border-line-hair bg-surface-card px-2.5 py-1.5">
                <Text class="font-mono text-(--text-body-sm) text-fg">{perm.command}</Text>
              </View>
            ) : null}

            {perm.diffPatch ? (
              <View
                class="rounded-(--radius-row) border border-line-hair bg-surface-card overflow-hidden"
                style={{ height: patchHeight(perm.diffPatch) }}
              >
                <DiffView
                  patch={perm.diffPatch}
                  layout="unified"
                  indicators="classic"
                  style={{ flex: 1 }}
                />
              </View>
            ) : null}

            {short ? (
              <View role="group" accessibilityLabel="Options" class="flex-row flex-wrap gap-2">
                {perm.options.map((opt, idx) => (
                  <CapsuleButton
                    testID={`chat-perm-option-${opt.keys.join("-")}`}
                    size="lg"
                    tone="filled"
                    label={optionText(opt)}
                    keys={props.keysWork() ? String(idx + 1) : ""}
                    ref={(view) => {
                      options[idx] = view;
                    }}
                    accessibilityLabel={`Pick ${idx + 1}: ${optionText(opt)}`}
                    disabled={isBusy}
                    onPress={() => props.onAnswer(perm.entryId, opt.keys, opt.label)}
                  />
                ))}
              </View>
            ) : terminalOnly ? (
              <View class="gap-2">
                <Text class="text-(--text-label) text-fg-subtle">
                  This one can only be answered in the terminal
                </Text>
                <View class="flex-row items-center">
                  <Button
                    testID="chat-perm-open-terminal"
                    variant="secondary"
                    size="sm"
                    label="Open in terminal"
                    accessibilityLabel="Open in terminal"
                    class="rounded-(--radius-capsule)"
                    onPress={props.onOpenTerminal}
                  />
                </View>
              </View>
            ) : (
              <View accessibilityLabel="Options" class="gap-0.5">
                {perm.options.map((opt, idx) => {
                  const keycap = String(idx + 1);
                  return (
                    <View
                      testID={`chat-perm-option-${opt.keys.join("-")}`}
                      role="button"
                      accessibilityLabel={`Pick ${keycap}: ${optionText(opt)}`}
                      ref={(view: ViewRef) => {
                        options[idx] = view;
                      }}
                      class="min-h-[32px] flex-row items-start gap-2.5 rounded-(--radius-row) px-2 py-1.5 hover:bg-fill-hover active:bg-fill-selected focus-visible:bg-fill-hover focus-visible:outline-2 focus-visible:outline-line-focus cursor-default"
                      onPress={() => {
                        if (!isBusy) {
                          props.onAnswer(perm.entryId, opt.keys, opt.label);
                        }
                      }}
                    >
                      {() =>
                        props.keysWork() ? (
                          <View class="w-[20px] h-[20px] items-center justify-center rounded-(--radius-inner) bg-fill-faint">
                            <Text class="font-mono text-(--text-caption) text-fg-subtle">
                              {keycap}
                            </Text>
                          </View>
                        ) : null
                      }
                      <View class="flex-1 gap-0.5">
                        <Text class="text-(--text-body-lg) text-fg">{optionText(opt)}</Text>
                        {opt.description ? (
                          <Text class="text-(--text-label) text-fg-subtle">{opt.description}</Text>
                        ) : null}
                      </View>
                    </View>
                  );
                })}

                <View class="flex-row items-center gap-2 pt-1">
                  {perm.escapeKey ? (
                    <View
                      testID="chat-perm-cancel"
                      role="button"
                      accessibilityLabel="Cancel (Esc)"
                      class="rounded-(--radius-row) px-2.5 py-1 hover:bg-fill-hover cursor-default"
                      onPress={() => {
                        if (!isBusy && perm.escapeKey) {
                          props.onAnswer(perm.entryId, [perm.escapeKey], "Cancel (Esc)");
                        }
                      }}
                    >
                      <Text class="text-(--text-label) text-danger">Cancel (Esc)</Text>
                    </View>
                  ) : null}
                  <View
                    testID="chat-perm-open-terminal"
                    role="button"
                    accessibilityLabel="Other reply in terminal"
                    class="rounded-(--radius-row) px-2.5 py-1 hover:bg-fill-hover cursor-default"
                    onPress={props.onOpenTerminal}
                  >
                    <Text class="text-(--text-label) text-fg-muted">Other reply...</Text>
                  </View>
                </View>
              </View>
            )}
          </View>
        );
      }}
    </View>
  );
}
