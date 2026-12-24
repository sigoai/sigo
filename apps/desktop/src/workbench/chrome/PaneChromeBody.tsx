import { type Accessor, type Signal, Text, View } from "nsh";
import { type PaneSummarySnapshot, SigoFiles } from "sigo-native";

import { type ChatDetailMode, ChatPane } from "../../chat/index.ts";
import { PaneReadyExplainer } from "../../explainer-ready/index.ts";
import { FilePaneContent } from "../../files/index.ts";
import {
  TerminalHistoryBoundary,
  TerminalSearchBar,
  TerminalSurface,
  type PaneSurfaceHandle,
  ViewportScrollPill,
} from "../../terminal/index.ts";
import type { PaneFocusSurface } from "./pane-chrome-model.ts";

/** The text lines up with the name in the title row above it (`PaneCard.dc.html`). */
const PANE_TERMINAL_PADDING = { x: 24, top: 4, bottom: 20 };

export interface PaneChromeBodyProps {
  readonly paneId: string;
  readonly surface: Accessor<PaneFocusSurface>;
  readonly isFilePane: Accessor<boolean>;
  readonly filePath: Accessor<string>;
  /** Environment and core of the scene that holds this pane. */
  readonly environmentId: Accessor<string>;
  readonly coreId: Accessor<string>;
  readonly showTerminal: Accessor<boolean>;
  readonly showChat: Accessor<boolean>;
  readonly chatDetailMode: Signal<ChatDetailMode>;
  readonly focused: Accessor<boolean>;
  readonly livePane: Accessor<PaneSummarySnapshot | undefined>;
  readonly keyboardStatus: Accessor<string>;
  readonly terminalId: Accessor<string>;
  readonly theme: Accessor<string>;
  readonly fontSizePx: Accessor<number>;
  readonly onSurfaceRef: (node: PaneSurfaceHandle) => void;
  readonly onFocusTerminal: () => void;
  readonly onSwitchToTerminal: () => void;
}

export function PaneChromeBody(props: PaneChromeBodyProps) {
  return (
    <View class="relative flex-1">
      {() =>
        props.isFilePane() ? (
          <FilePaneContent
            paneId={props.paneId}
            environmentId={props.environmentId}
            coreId={props.coreId}
            filePath={props.filePath}
          />
        ) : (
          <>
            <View
              testID={`terminal-surface-slot-${props.paneId}`}
              class="flex-1"
              style={{
                visibility: props.showTerminal() ? "visible" : "hidden",
                pointerEvents: props.showTerminal() ? "auto" : "none",
              }}
            >
              <TerminalSurface
                onSurface={(node) => {
                  props.onSurfaceRef(node);
                  if (props.focused() && props.showTerminal()) {
                    node.command("focus", {});
                  }
                }}
                paneId={props.paneId}
                terminalId={props.livePane()?.terminalId ?? ""}
                visible={props.showTerminal()}
                focused={props.focused() && props.showTerminal()}
                padding={PANE_TERMINAL_PADDING}
                backgroundToken={props.surface}
              />
              {() =>
                props.keyboardStatus() ? (
                  <View
                    testID={`terminal-pane-keyboard-status-${props.paneId}`}
                    role="status"
                    accessibilityLabel={props.keyboardStatus()}
                    class="absolute inset-x-0 top-1 items-center"
                    style={{ pointerEvents: "none" }}
                  >
                    <Text class="px-2.5 py-1 bg-surface-popover border border-line rounded-(--radius-capsule) text-(--text-caption) text-fg-on-popover select-none">
                      {props.keyboardStatus()}
                    </Text>
                  </View>
                ) : null
              }
              <TerminalHistoryBoundary
                pane={props.livePane}
                belowStatus={() => props.keyboardStatus() !== ""}
              />
              <TerminalSearchBar pane={props.livePane} onFocusTerminal={props.onFocusTerminal} />
              <ViewportScrollPill pane={props.livePane} />
              <PaneReadyExplainer paneId={props.paneId} focused={props.focused} />
            </View>
            <View
              testID={`chat-surface-slot-${props.paneId}`}
              class="absolute inset-0 flex-1"
              style={{
                visibility: props.showChat() ? "visible" : "hidden",
                pointerEvents: props.showChat() ? "auto" : "none",
              }}
            >
              <ChatPane
                paneId={props.paneId}
                terminal={() => ({
                  environmentId: props.environmentId(),
                  coreId: props.coreId(),
                  terminalId: props.terminalId(),
                })}
                active={props.showChat}
                detailMode={props.chatDetailMode}
                focused={props.focused}
                theme={props.theme}
                fontSizePx={props.fontSizePx}
                onSwitchToTerminal={props.onSwitchToTerminal}
                onOpenFile={(path, diffPatch) => {
                  try {
                    SigoFiles.openFileFromChat(
                      props.environmentId(),
                      props.coreId(),
                      path,
                      diffPatch ?? null,
                    );
                  } catch {
                    // Non-fatal in standalone fixtures.
                  }
                }}
              />
            </View>
          </>
        )
      }
    </View>
  );
}
