import { SPACING_UNIT_PX, terminalPalette } from "@sigo/design-tokens";
import { type Accessor, colorScheme, computed, nativeComponent, token, type Tokens } from "nsh";

export interface PaneSurfaceHandle {
  command(name: string, args?: Record<string, unknown>): void;
}

const PaneSurface = nativeComponent<{
  readonly paneId: string;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly padding: number;
  readonly palette: ReturnType<typeof terminalPalette>;
}>("sigo.pane", { props: ["padding", "paneId", "visible", "focused", "palette"] });

interface TerminalSurfaceProps {
  readonly paneId: string;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly minHeight?: number;
  readonly backgroundToken?: Accessor<Extract<keyof Tokens, `surface-${string}`>>;
  readonly onSurface?: (surface: PaneSurfaceHandle) => void;
}

export function TerminalSurface(props: TerminalSurfaceProps) {
  const palette = computed(() => {
    const base = terminalPalette("theme", colorScheme());
    const backgroundToken = props.backgroundToken?.();
    // NSH returns #RRGGBBAA. Terminal backgrounds are opaque RGB.
    return backgroundToken ? { ...base, background: token(backgroundToken).slice(0, 7) } : base;
  });

  return (
    <PaneSurface
      ref={(node) => props.onSurface?.(node)}
      testID={`pane-surface-${props.paneId}`}
      class="flex-1"
      style={{ minHeight: props.minHeight ?? 0 }}
      paneId={props.paneId}
      visible={props.visible}
      focused={props.focused}
      padding={2 * SPACING_UNIT_PX}
      palette={palette()}
    />
  );
}
