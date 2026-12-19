import { type Accessor, computed, Text, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputerSnapshot,
  type ComputersSnapshot,
  type InboxSnapshotVm,
  type LayoutShellSnapshot,
  type ScratchSnapshot,
  type ShellSnapshot,
  type ShortcutsSnapshot,
  SigoShell,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { AccountPanel, SensitiveActionDialog } from "./account/index.ts";
import { ComputerServiceCard, CoreLostBanner } from "./computer/index.ts";
import { ComputersPanel } from "./computers/index.ts";
import { InboxPanel } from "./inbox/index.ts";
import { CommandPaletteOverlay } from "./palette/index.ts";
import { desktopShellMetadata } from "./shell-state.ts";
import { DesktopShortcutsBootstrap, KeyboardSettingsView } from "./shortcuts/index.ts";
import { TerminalSettingsControls } from "./terminal/index.ts";
import { UpdatePrompts } from "./updater/UpdatePrompts.tsx";
import { ExplainerPeek, WebSurfaceView } from "./web-surface/index.ts";
import { WorkbenchView } from "./workbench/WorkbenchView.tsx";

const metadata = desktopShellMetadata();

export interface DesktopShellProps {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly shortcuts?: Accessor<ShortcutsSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly inbox?: Accessor<InboxSnapshotVm>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
}

export function DesktopShell(props: DesktopShellProps) {
  const hasWorkbench = computed(
    () =>
      props.snapshot().panes.length > 0 ||
      Boolean(props.layout && props.layout().connected && props.layout().spaces.length > 0),
  );
  const fullWebTabActive = computed(() =>
    Boolean(props.webSurface && props.webSurface().visible && !props.webSurface().peekOpen),
  );

  return (
    <View testID="desktop-shell-root" class="flex-1">
      {props.computerSnapshot ? <CoreLostBanner snapshot={props.computerSnapshot} /> : null}
      {() =>
        fullWebTabActive() ? null : hasWorkbench() ? (
          <WorkbenchView
            snapshot={props.snapshot}
            {...(props.layout ? { layout: props.layout } : {})}
            {...(props.scratch ? { scratch: props.scratch } : {})}
            {...(props.webSurface ? { webSurface: props.webSurface } : {})}
          />
        ) : (
          <View class="flex-1 items-center justify-start gap-2 p-3">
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
            {props.computerSnapshot ? (
              <ComputerServiceCard snapshot={props.computerSnapshot} />
            ) : null}
            {props.computers ? <ComputersPanel computers={props.computers} /> : null}
            {props.inbox ? <InboxPanel inbox={props.inbox} /> : null}
            <TerminalSettingsControls snapshot={props.snapshot} />
          </View>
        )
      }
      {props.webSurface ? (
        <ExplainerPeek
          webSurface={props.webSurface}
          {...(props.layout ? { theme: props.layout().theme } : {})}
        />
      ) : null}
      {props.webSurface ? (
        <WebSurfaceView
          webSurface={props.webSurface}
          {...(props.layout ? { theme: props.layout().theme } : {})}
        />
      ) : null}
      {props.account ? <SensitiveActionDialog account={props.account} /> : null}
      {props.updaterSnapshot ? <UpdatePrompts snapshot={props.updaterSnapshot} /> : null}
      {props.shortcuts ? (
        <DesktopShortcutsBootstrap
          shortcuts={props.shortcuts}
          {...(props.layout ? { layout: props.layout } : {})}
        />
      ) : null}
      {props.shortcuts ? (
        <CommandPaletteOverlay
          shortcuts={props.shortcuts}
          {...(props.layout ? { layout: props.layout } : {})}
        />
      ) : null}
      {() =>
        props.shortcuts && props.shortcuts().settingsOpen ? (
          <KeyboardSettingsView
            shortcuts={props.shortcuts}
            {...(props.layout ? { theme: props.layout().theme } : {})}
          />
        ) : null
      }
    </View>
  );
}
