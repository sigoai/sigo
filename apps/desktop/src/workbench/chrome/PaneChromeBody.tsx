import { type Accessor, nativeComponent, View } from "nsh";
import { type PaneSummarySnapshot, SigoFiles } from "sigo-native";

import { ChatPane } from "../../chat/index.ts";
import { FilePaneContent } from "../../files/index.ts";
import { TerminalSearchBar, ViewportScrollPill } from "../../terminal/index.ts";

export interface PaneSurfaceHandle {
  command(name: string, args?: Record<string, unknown>): void;
}

const PaneSurface = nativeComponent<{
  readonly paneId: string;
  readonly visible?: boolean;
  readonly focused?: boolean;
}>("sigo.pane", { props: ["paneId", "visible", "focused"] });

export interface PaneChromeBodyProps {
  readonly paneId: string;
  readonly isFilePane: Accessor<boolean>;
  readonly filePath: Accessor<string>;
  readonly showTerminal: Accessor<boolean>;
  readonly showChat: Accessor<boolean>;
  readonly focused: Accessor<boolean>;
  readonly livePane: Accessor<PaneSummarySnapshot | undefined>;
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
          <FilePaneContent paneId={props.paneId} filePath={props.filePath} />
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
              <PaneSurface
                ref={(node: PaneSurfaceHandle) => {
                  props.onSurfaceRef(node);
                  if (props.focused() && props.showTerminal()) {
                    node.command("focus", {});
                  }
                }}
                testID={`pane-surface-${props.paneId}`}
                paneId={props.paneId}
                visible={props.showTerminal()}
                focused={props.focused() && props.showTerminal()}
                class="flex-1"
              />
              <TerminalSearchBar pane={props.livePane} onFocusTerminal={props.onFocusTerminal} />
              <ViewportScrollPill pane={props.livePane} />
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
                terminalId={props.terminalId}
                active={props.showChat}
                theme={props.theme}
                fontSizePx={props.fontSizePx}
                onSwitchToTerminal={props.onSwitchToTerminal}
                onOpenFile={(path, diffPatch) => {
                  try {
                    SigoFiles.openFileFromChat(path, diffPatch ?? null);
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
