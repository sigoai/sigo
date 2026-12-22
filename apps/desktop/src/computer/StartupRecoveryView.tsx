import { type Accessor, Text, View } from "nsh";
import type { ComputerSnapshot, UpdaterSnapshot } from "sigo-native";

import { openSettings } from "../settings/index.ts";
import { SettingsButton, SettingsPageTitle } from "../ui/index.ts";
import { describeStartupRecovery } from "./computer-format.ts";
import { createServiceActions } from "./service-actions.ts";

/**
 * The main window until this computer can open its workbench (`DeskComputerOffline.dc.html`): the
 * workbench's ground and raised card, one sentence, and one button.
 */
export function StartupRecoveryView(props: {
  readonly snapshot: Accessor<ComputerSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly inMainStage?: boolean;
}) {
  const actions = createServiceActions(props.snapshot, props.updaterSnapshot);
  const copy = () => describeStartupRecovery(props.snapshot(), props.updaterSnapshot?.());
  return (
    <View
      testID="desktop-startup-recovery"
      class="absolute inset-0 flex-col px-2 pb-2 bg-surface-ground"
    >
      <View
        class="h-[52px] shrink-0 flex-row items-center justify-end px-3"
        desktop={{ windowDrag: !props.inMainStage }}
      >
        <View desktop={{ windowDrag: false }}>
          <SettingsButton
            inset
            testID="desktop-recovery-settings"
            label="Settings"
            onPress={() => openSettings()}
          />
        </View>
      </View>
      <View class="flex-1 flex-col items-center justify-center gap-1.5 pb-[72px] rounded-(--radius-card) corner-squircle bg-surface-pane border-[0.5px] border-line">
        {() => {
          const { title, why, action, actionLabel, details } = copy();
          return (
            <>
              <SettingsPageTitle title={title} />
              {why ? (
                <Text class="max-w-[480px] text-center text-(--text-body) text-fg-muted">
                  {why}
                </Text>
              ) : null}
              <View class="mt-3.5 flex-row items-center gap-2.5">
                {action ? (
                  <SettingsButton
                    testID="desktop-computer-service-action"
                    variant="primary"
                    label={actionLabel ?? "Try again"}
                    disabled={actions.busy()}
                    onPress={() => void actions.run(action)}
                  />
                ) : null}
                {details ? (
                  <SettingsButton
                    inset
                    label="Copy details"
                    onPress={() => void actions.copy(details)}
                  />
                ) : null}
              </View>
              {actions.error() ? (
                <Text role="alert" class="text-(--text-label) text-danger">
                  {actions.error()}
                </Text>
              ) : null}
            </>
          );
        }}
      </View>
    </View>
  );
}
