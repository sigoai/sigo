import { mount, Storage, View } from "nsh";
import { Window } from "nsh/desktop";

import type { OperationApprovalVm } from "../../inbox/index.ts";
import { ChatRequestCard } from "../ChatRequestCard.tsx";
import type { PermissionPromptVm } from "../types.ts";

export const FIXTURE_BOARD = "RequestCard";
export const FIXTURE_WINDOW_ID = "fixture";
export const FIXTURE_SIZE = { width: 560, height: 300 } as const;
export const FIXTURE_THEMES = ["dark", "light"] as const;
export const FIXTURE_STATES = [
  { platform: "desk", requestMode: "options", settled: "false" },
  { platform: "desk", requestMode: "question", settled: "false" },
  { platform: "desk", requestMode: "terminal", settled: "false" },
  { platform: "desk", requestMode: "options", settled: "true" },
  { platform: "desk", requestMode: "approval", settled: "false" },
  { platform: "desk", requestMode: "approval-expired", settled: "false" },
  { platform: "desk", requestMode: "approval-unavailable", settled: "false" },
  { platform: "desk", requestMode: "approval", settled: "true" },
] as const;

interface FixtureState {
  readonly requestMode: string;
  readonly settled: boolean;
}

async function readState(): Promise<FixtureState> {
  try {
    const raw = await Storage.getItem("sigo_fixture_state");
    if (!raw) return { requestMode: "options", settled: false };
    const parsed = JSON.parse(raw) as { requestMode?: string; settled?: string | boolean };
    return {
      requestMode: parsed.requestMode ?? "options",
      settled: parsed.settled === true || parsed.settled === "true",
    };
  } catch {
    // Fall back to default state when fixture storage is absent.
    return { requestMode: "options", settled: false };
  }
}

const current = await readState();
const isApproval = current.requestMode.startsWith("approval");

const approval: OperationApprovalVm | null = isApproval
  ? {
      id: "op-fixture",
      environmentId: "local",
      action: "Restart Computer service",
      agent: "Claude Code",
      fromComputer: "MacBook Pro",
      targetComputer: "Build Server",
      state:
        current.requestMode === "approval-expired"
          ? "expired"
          : current.requestMode === "approval-unavailable"
            ? "unavailable"
            : current.settled
              ? "approved"
              : "pending",
      decidedBy: current.settled ? "iPhone" : null,
    }
  : null;

const permission: PermissionPromptVm | null = isApproval
  ? null
  : {
      entryId: "req-fixture",
      source: "inbox",
      header: current.requestMode === "question" ? "Acceptance" : null,
      waitedLabel:
        current.requestMode === "question"
          ? "Acceptance · Waiting for reply · 4 min"
          : "Waiting for reply · 4 min",
      question: 'Mark them as "unverified items" and advance to done?',
      command: null,
      diffPatch: null,
      options:
        current.requestMode === "terminal"
          ? []
          : current.requestMode === "question"
            ? [
                {
                  label: "Mark as unverified, advance to done",
                  description:
                    "Android checks stay open as unverified items; the ticket moves to done now.",
                  keys: ["1"],
                },
                {
                  label: "Wait for Android testing",
                  description:
                    "Keep the ticket in review until observing, take control and input are tested on a device.",
                  keys: ["2"],
                },
                { label: "Other reply...", description: null, keys: ["3"] },
              ]
            : [
                { label: "Mark as unverified, advance to done", description: null, keys: ["1"] },
                {
                  label: "Wait for me to finish testing on Android",
                  description: null,
                  keys: ["2"],
                },
                { label: "Other reply...", description: null, keys: ["3"] },
              ],
      escapeKey: null,
      multiple: current.requestMode === "terminal",
      settled: current.settled,
      settledLabel: current.settled ? "Mark as unverified, advance to done" : null,
    };

mount(() => (
  <Window id={FIXTURE_WINDOW_ID} title="RequestCard" defaultSize={FIXTURE_SIZE}>
    <View class="flex-1 bg-surface-popover p-4">
      <ChatRequestCard
        keysWork={() => true}
        permission={() => permission}
        approval={() => approval}
        answering={() => false}
        onAnswer={() => {}}
        onDecideApproval={() => {}}
        onOpenTerminal={() => {}}
      />
    </View>
  </Window>
));
