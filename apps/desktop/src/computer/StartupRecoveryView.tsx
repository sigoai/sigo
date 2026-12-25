import { type Accessor, Text, View } from "nsh";
import type { ComputerSnapshot, UpdaterSnapshot } from "sigo-native";

import { EmptyPage } from "../shell/EmptyPage.tsx";
import { CapsuleButton } from "../ui/index.ts";
import { describeService } from "./computer-format.ts";
import { createServiceActions } from "./service-actions.ts";

const ALWAYS = () => true;

/** The work area while the terminals of this computer cannot open (`DeskComputerOffline.dc.html`). */
export function StartupRecoveryView(props: {
  readonly snapshot: Accessor<ComputerSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
}) {
  const actions = createServiceActions(props.snapshot, props.updaterSnapshot);
  return (
    <View testID="desktop-startup-recovery" class="relative flex-1 flex-col">
      {() => {
        const problem = describeService(props.snapshot().service, props.updaterSnapshot?.());
        if (!problem?.page) return null;
        const { title, page, action, actionLabel, details } = problem;
        return (
          <EmptyPage testID="desktop-computer-page" title={title} {...page} active={ALWAYS}>
            {action ? (
              <CapsuleButton
                testID="desktop-computer-service-action"
                size="lg"
                tone="primary"
                label={actionLabel ?? "Try again"}
                disabled={actions.busy()}
                onPress={() => void actions.run(action)}
              />
            ) : null}
            {details ? (
              <CapsuleButton
                testID="desktop-computer-copy-details"
                size="lg"
                tone="quiet"
                label="Copy details"
                onPress={() => void actions.copy(details)}
              />
            ) : null}
          </EmptyPage>
        );
      }}
      {() =>
        actions.error() ? (
          <Text
            role="alert"
            class="absolute left-8 right-8 bottom-8 text-center text-(--text-label) text-danger"
          >
            {actions.error()}
          </Text>
        ) : null
      }
    </View>
  );
}
