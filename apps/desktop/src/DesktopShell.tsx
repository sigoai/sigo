import { type Accessor, computed, Text, View } from "nsh";
import {
  type AccountSnapshot,
  type LayoutShellSnapshot,
  type ShellSnapshot,
  SigoShell,
  type UpdaterSnapshot,
} from "sigo-native";

import { AccountPanel, SensitiveActionDialog } from "./account/index.ts";
import { desktopShellMetadata } from "./shell-state.ts";
import { UpdatePrompts } from "./updater/UpdatePrompts.tsx";
import { WorkbenchView } from "./workbench/WorkbenchView.tsx";

const metadata = desktopShellMetadata();

export interface DesktopShellProps {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
}

export function DesktopShell(props: DesktopShellProps) {
  const hasWorkbench = computed(
    () =>
      props.snapshot().panes.length > 0 ||
      Boolean(props.layout && props.layout().connected && props.layout().spaces.length > 0),
  );

  return (
    <View testID="desktop-shell-root" class="flex-1">
      {() =>
        hasWorkbench() ? (
          <WorkbenchView
            snapshot={props.snapshot}
            {...(props.layout ? { layout: props.layout } : {})}
          />
        ) : (
          <View class="flex-1 items-center justify-center gap-3 p-6">
            <Text testID="desktop-shell-title" class="font-semibold">
              {() => props.snapshot().windowTitle}
            </Text>
            <Text testID="desktop-shell-status">{() => props.snapshot().statusLabel}</Text>
            <Text testID="desktop-shell-counter">
              {() => `Counter: ${props.snapshot().counter} (rev ${props.snapshot().revision})`}
            </Text>
            <Text testID="desktop-shell-runtime">
              {() =>
                `Runtime: ${props.snapshot().runtimeReady ? "ready" : "starting"} | Commands: ${metadata.commandsPackage}`
              }
            </Text>
            <View
              testID="desktop-shell-increment"
              role="button"
              class="rounded-md px-3 py-2"
              onPress={() => {
                void SigoShell.increment();
              }}
            >
              <Text>Increment</Text>
            </View>
            {props.account ? <AccountPanel account={props.account} /> : null}
          </View>
        )
      }
      {props.account ? <SensitiveActionDialog account={props.account} /> : null}
      {props.updaterSnapshot ? <UpdatePrompts snapshot={props.updaterSnapshot} /> : null}
    </View>
  );
}
