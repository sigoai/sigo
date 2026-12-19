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
import { workbenchTokens } from "./workbench/tokens.ts";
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

function WorkbenchStageHost(props: {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly hidden: Accessor<boolean>;
}) {
  return (
    <View
      testID="desktop-workbench-stage-host"
      class={props.hidden() ? "absolute inset-0" : "flex-1"}
      style={{
        visibility: props.hidden() ? "hidden" : "visible",
        pointerEvents: props.hidden() ? "none" : "auto",
      }}
    >
      <WorkbenchView
        snapshot={props.snapshot}
        stageHidden={props.hidden}
        {...(props.layout ? { layout: props.layout } : {})}
        {...(props.scratch ? { scratch: props.scratch } : {})}
        {...(props.webSurface ? { webSurface: props.webSurface } : {})}
      />
    </View>
  );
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
  const resolvedTheme = computed<"dark" | "light">(() => {
    const raw = props.webSurface?.().resolvedTheme ?? props.layout?.().theme ?? "dark";
    return raw === "light" ? "light" : "dark";
  });
  const shellTokens = computed(() => workbenchTokens(resolvedTheme()));

  return (
    <View
      testID="desktop-shell-root"
      class="flex-1"
      style={{ backgroundColor: shellTokens().surfaceGround }}
    >
      {props.computerSnapshot ? (
        <CoreLostBanner snapshot={props.computerSnapshot} theme={resolvedTheme} />
      ) : null}
      {() =>
        hasWorkbench() ? (
          <WorkbenchStageHost
            snapshot={props.snapshot}
            hidden={fullWebTabActive}
            {...(props.layout ? { layout: props.layout } : {})}
            {...(props.scratch ? { scratch: props.scratch } : {})}
            {...(props.webSurface ? { webSurface: props.webSurface } : {})}
          />
        ) : fullWebTabActive() ? null : (
          <View class="flex-1 items-center justify-start gap-2 p-3">
            <Text
              testID="desktop-shell-title"
              class="font-semibold"
              style={{ color: shellTokens().fg }}
            >
              {() => props.snapshot().windowTitle}
            </Text>
            <Text testID="desktop-shell-status" style={{ color: shellTokens().fgMuted }}>
              {() => props.snapshot().statusLabel}
            </Text>
            <Text testID="desktop-shell-runtime" style={{ color: shellTokens().fgSubtle }}>
              {() =>
                `Runtime: ${props.snapshot().runtimeReady ? "ready" : "starting"} | Commands: ${metadata.commandsPackage}`
              }
            </Text>
            {props.account ? <AccountPanel account={props.account} theme={resolvedTheme} /> : null}
            {props.computerSnapshot ? (
              <ComputerServiceCard snapshot={props.computerSnapshot} theme={resolvedTheme} />
            ) : null}
            {props.computers ? (
              <ComputersPanel computers={props.computers} theme={resolvedTheme} />
            ) : null}
            {props.inbox ? <InboxPanel inbox={props.inbox} theme={resolvedTheme()} /> : null}
            <TerminalSettingsControls snapshot={props.snapshot} theme={resolvedTheme} />
          </View>
        )
      }
      {props.webSurface ? (
        <ExplainerPeek
          webSurface={props.webSurface}
          {...(props.layout ? { theme: () => props.layout!().theme } : {})}
        />
      ) : null}
      {props.webSurface ? (
        <WebSurfaceView
          webSurface={props.webSurface}
          {...(props.layout ? { theme: () => props.layout!().theme } : {})}
        />
      ) : null}
      {props.account ? (
        <SensitiveActionDialog account={props.account} theme={resolvedTheme} />
      ) : null}
      {props.updaterSnapshot ? (
        <UpdatePrompts
          snapshot={props.updaterSnapshot}
          theme={resolvedTheme}
          showSettings={() => !hasWorkbench()}
        />
      ) : null}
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
