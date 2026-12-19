import { type Accessor, Text, View } from "nsh";
import { type ComputerEntrySnapshot, type ComputersSnapshot, SigoComputers } from "sigo-native";

import {
  formatComputerQuota,
  formatComputerStatusLabel,
  formatRemoveComputerTitle,
  formatVerificationCode,
} from "./computer-tokens.ts";

export interface ComputersPanelProps {
  readonly computers: Accessor<ComputersSnapshot>;
}

function visibleComputers(snap: ComputersSnapshot): readonly ComputerEntrySnapshot[] {
  if (!snap.signedIn || snap.filter === "this") {
    return snap.computers.filter((c) => c.isSelf);
  }
  if (snap.filter === "all") {
    return snap.computers;
  }
  return snap.computers.filter((c) => c.environmentId === snap.filter);
}

/**
 * Native Desktop `My computers` and cross-computer access surface aligned with
 * `DeskDevices`, `WebEnvironments`, and `DeskComputerOffline` (ADR-0087, SIGO-1055).
 *
 * Strictly renders acyclic snapshots from `SigoComputers` and dispatches typed intents back to
 * Rust; never holds credentials, terminal bytes, or domain connection logic.
 */
export function ComputersPanel(props: ComputersPanelProps) {
  return (
    <View testID="desktop-computers-panel" class="flex flex-col gap-3 rounded-lg p-4">
      {() => {
        const snap = props.computers();
        if (!snap.signedIn && snap.computers.length === 0) {
          return null;
        }
        const visible = visibleComputers(snap);
        const hasRemoveConfirm = snap.removeConfirmEnvironmentId.length > 0;

        return (
          <View class="flex flex-col gap-3">
            <View class="flex flex-row items-center justify-between gap-2">
              <View class="flex flex-col gap-1">
                <Text testID="desktop-computers-heading" class="font-semibold">
                  My computers
                </Text>
                {snap.signedIn ? (
                  <Text testID="desktop-computers-quota">
                    {formatComputerQuota(snap.computers.length, snap.quota)}
                  </Text>
                ) : null}
              </View>

              {snap.signedIn ? (
                <View class="flex flex-row gap-2">
                  <View
                    testID="desktop-computers-filter-this"
                    role="button"
                    class="rounded-md px-2 py-1"
                    onPress={() => {
                      void SigoComputers.setFilter("this");
                    }}
                  >
                    <Text>This computer</Text>
                  </View>
                  <View
                    testID="desktop-computers-filter-all"
                    role="button"
                    class="rounded-md px-2 py-1"
                    onPress={() => {
                      void SigoComputers.setFilter("all");
                    }}
                  >
                    <Text>All computers</Text>
                  </View>
                  <View
                    testID="desktop-computers-refresh"
                    role="button"
                    class="rounded-md px-2 py-1"
                    onPress={() => {
                      void SigoComputers.refresh();
                    }}
                  >
                    <Text>Refresh</Text>
                  </View>
                </View>
              ) : null}
            </View>

            {snap.opening ? <Text testID="desktop-computers-opening">Opening...</Text> : null}

            <View testID="desktop-computers-list" class="flex flex-col gap-2">
              {visible.map((computer) => (
                <View
                  testID={`computer-row-${computer.environmentId}`}
                  class="flex flex-col gap-1 rounded-md p-3"
                >
                  <View class="flex flex-row items-center justify-between gap-2">
                    <Text class="font-semibold">{computer.name}</Text>
                    <Text>{formatComputerStatusLabel(computer.status, computer.isSelf)}</Text>
                  </View>

                  {computer.status === "pending_approval" &&
                  computer.verificationCode.length > 0 ? (
                    <Text testID={`computer-approval-${computer.environmentId}`}>
                      {formatVerificationCode(computer.verificationCode)}
                    </Text>
                  ) : null}

                  {computer.status === "refused" ? (
                    <View class="flex flex-row items-center gap-2">
                      <Text testID={`computer-refused-${computer.environmentId}`}>
                        This computer refused access
                      </Text>
                      <View
                        testID={`computer-retry-${computer.environmentId}`}
                        role="button"
                        class="rounded-md px-2 py-1"
                        onPress={() => {
                          void SigoComputers.retryComputer(computer.environmentId);
                        }}
                      >
                        <Text>Retry</Text>
                      </View>
                    </View>
                  ) : null}

                  {computer.canRemove ? (
                    <View
                      testID={`computer-remove-${computer.environmentId}`}
                      role="button"
                      class="rounded-md px-2 py-1"
                      onPress={() => {
                        void SigoComputers.requestRemoveComputer(computer.environmentId);
                      }}
                    >
                      <Text>{`Remove ${computer.name}`}</Text>
                    </View>
                  ) : null}

                  {computer.spaces.length > 0 ? (
                    <View class="flex flex-col gap-1">
                      {computer.spaces.map((space) => (
                        <Text>{space.name}</Text>
                      ))}
                    </View>
                  ) : null}
                </View>
              ))}
            </View>

            {hasRemoveConfirm ? (
              <View
                testID="desktop-computer-remove-dialog"
                class="flex flex-col gap-2 rounded-lg p-4"
              >
                <Text testID="desktop-computer-remove-title" class="font-semibold">
                  {formatRemoveComputerTitle(snap.removeConfirmName)}
                </Text>
                <Text>
                  It leaves My computers and frees a slot. To add it back, sign in on that computer
                  again.
                </Text>
                <View class="flex flex-row gap-2">
                  <View
                    testID="desktop-computer-remove-cancel"
                    role="button"
                    class="rounded-md px-3 py-1"
                    onPress={() => {
                      void SigoComputers.cancelRemoveComputer();
                    }}
                  >
                    <Text>Cancel</Text>
                  </View>
                  <View
                    testID="desktop-computer-remove-confirm"
                    role="button"
                    class="rounded-md px-3 py-1"
                    onPress={() => {
                      void SigoComputers.confirmRemoveComputer(snap.removeConfirmEnvironmentId);
                    }}
                  >
                    <Text>Remove computer</Text>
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
