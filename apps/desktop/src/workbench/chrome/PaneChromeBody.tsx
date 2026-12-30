import { type Accessor, Text, View } from "nsh";
import { type PaneSummarySnapshot, SigoFiles } from "sigo-native";

import { ChatPane } from "../../chat/index.ts";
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

/** Near the card edge, so the grid keeps its columns in a split (`PaneCard.dc.html`). */
const PANE_TERMINAL_PADDING = { x: 8, top: 4, bottom: 20 };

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
  readonly focused: Accessor<boolean>;
  readonly livePane: Accessor<PaneSummarySnapshot | undefined>;
  readonly keyboardStatus: Accessor<string>;
  readonly terminalId: Accessor<string>;
  /** Where the pane's agent works, for its Chat. */
  readonly computer: Accessor<string>;
  readonly folder: Accessor<string>;
  readonly isLocal: Accessor<boolean>;
  /** Shows the changed files; null where there is no Files card. */
  readonly onViewChanges: (() => void) | null;
  readonly onSurfaceRef: (node: PaneSurfaceHandle) => void;
  readonly onFocusTerminal: () => void;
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
                mountKey={props.livePane()?.mountKey}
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
                focused={props.focused}
                computer={props.computer}
                folder={props.folder}
                isLocal={props.isLocal}
                onViewChanges={props.onViewChanges}
                onOpenFile={(path, patch) => {
                  try {
                    SigoFiles.openFileFromChat(props.environmentId(), props.coreId(), path, patch);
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
