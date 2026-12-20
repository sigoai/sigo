import { terminalPalette } from "@sigo/design-tokens";
import { colorScheme, nativeComponent } from "nsh";

export interface PaneSurfaceHandle {
  command(name: string, args?: Record<string, unknown>): void;
}

const PaneSurface = nativeComponent<{
  readonly paneId: string;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly palette: ReturnType<typeof terminalPalette>;
}>("sigo.pane", { props: ["paneId", "visible", "focused", "palette"] });

interface TerminalSurfaceProps {
  readonly paneId: string;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly minHeight?: number;
  readonly onSurface?: (surface: PaneSurfaceHandle) => void;
}

export function TerminalSurface(props: TerminalSurfaceProps) {
  return (
    <PaneSurface
      ref={(node) => props.onSurface?.(node)}
      testID={`pane-surface-${props.paneId}`}
      class="flex-1"
      style={{ minHeight: props.minHeight ?? 0 }}
      paneId={props.paneId}
      visible={props.visible}
      focused={props.focused}
      palette={terminalPalette("theme", colorScheme())}
    />
  );
}
