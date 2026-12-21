import { type Accessor, Scroll, Text, View } from "nsh";
import type { ComputerSnapshot, UpdaterSnapshot } from "sigo-native";

import { openSettings } from "../settings/index.ts";
import { Button } from "../ui/index.ts";
import { ComputerServiceCard } from "./ComputerServiceCard.tsx";

export function StartupRecoveryView(props: {
  readonly snapshot: Accessor<ComputerSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly inMainStage?: boolean;
}) {
  return (
    <View testID="desktop-startup-recovery" class="absolute inset-0 flex-col bg-surface-card">
      <View
        class="h-[44px] flex-row items-center border-b border-line-hair bg-surface-ground px-4"
        desktop={{ windowDrag: !props.inMainStage }}
      >
        <View class="flex-1" />
        <Text class="text-(--text-body) font-semibold text-fg">Sigo</Text>
        <View class="flex-1 flex-row justify-end" desktop={{ windowDrag: false }}>
          <Button
            testID="desktop-recovery-settings"
            size="sm"
            label="Settings"
            onPress={() => openSettings()}
          />
        </View>
      </View>
      <Scroll class="flex-1">
        <View class="flex-col items-center pt-40 pb-16 px-6">
          <View class="w-full max-w-[624px] flex-col gap-2">
            <Text class="text-(--text-display-sm) font-semibold text-fg">
              Workbench unavailable
            </Text>
            <Text class="text-(--text-body) text-fg-muted mb-4">
              {() =>
                ["updateDesktop", "updateComputer"].includes(props.snapshot().servicePhase)
                  ? "The workbench will open once Desktop can connect to this computer."
                  : "The workbench will open once the computer service is online."
              }
            </Text>
            <ComputerServiceCard
              snapshot={props.snapshot}
              {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
            />
          </View>
        </View>
      </Scroll>
    </View>
  );
}
