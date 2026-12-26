import { TERMINAL_SCHEME_NAMES, terminalPalette } from "@sigo/design-tokens";
import { type Accessor, colorScheme, computed, nativeComponent, token, type Tokens } from "nsh";
import { SigoShell } from "sigo-native";

export interface PaneSurfaceHandle {
  command(name: string, args?: Record<string, unknown>): void;
}

/** Room around the text in points, the same at the left and right. */
export interface TerminalPadding {
  readonly x: number;
  readonly top: number;
  readonly bottom: number;
}

const DEFAULT_PADDING: TerminalPadding = { x: 8, top: 8, bottom: 8 };

const PaneSurface = nativeComponent<{
  readonly paneId: string;
  readonly mountKey: number;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly padding: TerminalPadding;
  readonly palette: ReturnType<typeof terminalPalette>;
  readonly defaultColors: { readonly foreground: string; readonly background: string };
}>("sigo.pane", {
  props: ["padding", "paneId", "mountKey", "visible", "focused", "palette", "defaultColors"],
});

const shell = await SigoShell.snapshot();

interface TerminalSurfaceProps {
  readonly paneId: string;
  /** `mountKey` of the pane's snapshot: the surface binds to the mounted terminal each time it changes. */
  readonly mountKey: number | undefined;
  readonly visible: boolean;
  readonly focused: boolean;
  readonly minHeight?: number;
  readonly padding?: TerminalPadding;
  readonly backgroundToken?: Accessor<Extract<keyof Tokens, `surface-${string}`>>;
  readonly onSurface?: (surface: PaneSurfaceHandle) => void;
}

export function TerminalSurface(props: TerminalSurfaceProps) {
  const scheme = computed(() => {
    const kept = shell().terminalColorScheme;
    return TERMINAL_SCHEME_NAMES.find((name) => name === kept) ?? "theme";
  });
  // Only terminals that follow the theme blend into the pane around them.
  const inCard = computed(() => scheme() === "theme" && props.backgroundToken !== undefined);
  const palette = computed(() => {
    const base = terminalPalette(scheme(), colorScheme());
    const backgroundToken = inCard() ? props.backgroundToken?.() : undefined;
    // NSH returns #RRGGBBAA. Terminal backgrounds are opaque RGB.
    return backgroundToken ? { ...base, background: token(backgroundToken).slice(0, 7) } : base;
  });
  // What programs see when they query colors (OSC 10/11). Cards always report the focused surface,
  // so moving focus never makes programs repaint (ADR-0028).
  const defaultColors = computed(() => {
    const { background, foreground } = terminalPalette(scheme(), colorScheme());
    return {
      foreground,
      background: inCard() ? token("surface-pane").slice(0, 7) : background,
    };
  });

  return (
    <PaneSurface
      ref={(node) => props.onSurface?.(node)}
      testID={`pane-surface-${props.paneId}`}
      class="flex-1"
      style={{ minHeight: props.minHeight ?? 0 }}
      paneId={props.paneId}
      mountKey={props.mountKey ?? 0}
      visible={props.visible}
      focused={props.focused}
      padding={props.padding ?? DEFAULT_PADDING}
      palette={palette()}
      defaultColors={defaultColors()}
    />
  );
}
