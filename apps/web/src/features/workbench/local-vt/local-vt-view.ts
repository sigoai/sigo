import type { TerminalRenderer } from "@sigo/terminal-renderer/client";
import {
  measureCell,
  mountTerminalView,
  wasmColor,
  type TerminalFileLink,
  type TerminalView,
} from "@sigo/terminal-view";
import type { TerminalGrid } from "@sigo/terminals/contract";

import { currentTerminalLook } from "../../settings/terminal-appearance.ts";
import { paneGridFor } from "../pane-layout.ts";
import { isForwardedHostKey, terminalKeyPolicy } from "../shortcuts.ts";
import { cardSurface } from "../terminal-session-types.ts";
import type { AttachTerminalViewport } from "../terminal-viewport.ts";
import { LocalQueryFailed, type LocalMount } from "./local-channel.ts";
import type { LocalChannel } from "./local-channel.ts";
import { localSearchHost } from "./local-search.ts";
import type { LocalVtAttention } from "./local-vt-attention.ts";
import type { LocalVtInput } from "./local-vt-input.ts";
import type { LocalVtPorts } from "./local-vt-link.ts";
import type { ScreenModel } from "./screen-model.ts";

export interface StreamParts {
  readonly element: HTMLDivElement;
  readonly renderer: TerminalRenderer;
  readonly channel: LocalChannel;
  readonly ports: LocalVtPorts;
}

// Mounting the terminal view and native scroll viewport for one local pane mount (ADR-0028): look, surface,
// host search, file links, key policy, and the viewport binding owned by the runtime session.

export interface ViewMountInput {
  readonly parts: StreamParts;
  readonly mount: () => LocalMount | undefined;
  readonly attention: LocalVtAttention;
  readonly input: LocalVtInput;
  readonly model: ScreenModel;
  readonly size: TerminalGrid;
  readonly onCell: () => void;
  readonly onDetach: (detach: ReturnType<AttachTerminalViewport>) => void;
  readonly terminalFile: (
    action: "check" | "open",
    link: TerminalFileLink,
    signal?: AbortSignal,
  ) => Promise<boolean>;
}

export function mountLocalTerminalView(input: ViewMountInput): TerminalView {
  const {
    parts,
    mount,
    attention,
    input: keyboard,
    model: screen,
    size,
    terminalFile,
    onCell,
    onDetach,
  } = input;
  const { ports, element, renderer } = parts;
  const { look, theme, fontFamily } = currentTerminalLook();
  const search = (needle: string, options: Parameters<LocalMount["search"]>[1]) =>
    mount()?.search(needle, options) ?? Promise.reject(new LocalQueryFailed());
  const view = mountTerminalView(element, {
    ...size,
    appearance: { fontSize: ports.fontSize(), fontFamily, theme },
    label: "Terminal input",
    inputTabIndex: -1,
    fileLinks: ports.fileLinks && ((action, link, signal) => terminalFile(action, link, signal)),
    allowHostKey: isForwardedHostKey,
    ...terminalKeyPolicy,
    externalScroll: true,
    ...(ports.peek && {
      screenClick: {
        pending: () => !attention.ownsInput(),
        activate: keyboard.screenClick,
      },
    }),
    model: screen,
    // Appearance changes (font, DPR) change the device-pixel cell without a SAB frame: resend the cell size right away.
    renderer: {
      attach: (container) => renderer.attach(container),
      configure: (look) => {
        renderer.configure(look);
        onCell();
      },
      overlay: (state) => renderer.overlay(state),
    },
    host: localSearchHost({ search }, () => screen),
  });
  ports.viewer.look = look;
  applySurface(parts, view, mount());
  onDetach(bindViewport(parts, view, screen, attention));
  view.setVisible(parts.ports.viewer.visible || !!parts.ports.viewer.preparing);
  view.on("input", (event) => {
    // Output right after local input draws without waiting for the shared output tick (ADR-0049 decision 6).
    if (event.mouse?.action !== "motion") renderer.noteInput();
    keyboard.input(event);
  });
  view.on("focus", (focused) => keyboard.focus(focused, screen));
  return view;
}

/** Terminal default background follows the mounted card surface; core answers color queries with the pane's colors. */
export function applySurface(
  parts: StreamParts,
  view: TerminalView,
  mount: LocalMount | undefined,
) {
  const container = parts.ports.viewport();
  mount?.setColors(viewerColors(container));
  if (!container) return;
  container.style.setProperty("--surface-terminal", currentTerminalLook().theme.background ?? "");
  const surface = cardSurface(container);
  if (surface) {
    view.setSurface(surface);
    container.style.setProperty("--surface-terminal", surface);
  }
}

/**
 * Default colors core answers OSC 10/11/12 with (as 0xRRGGBB): scheme foreground and cursor, and as background the focused surface
 * (surface-pane for a workbench pane card or unmounted runtime pane, surface-card for Scratch), never the dimmed unfocused one, so a focus
 * change pushes no color change to programs. Outside a card (Peek) the terminal draws the scheme background.
 */
export function viewerColors(container: HTMLElement | null) {
  const { theme } = currentTerminalLook();
  const surfaceToken = !container
    ? "--surface-pane"
    : container.closest('[data-slot="pane-card"]')
      ? "--surface-pane"
      : container.closest("[data-terminal-surface]")
        ? "--surface-card"
        : "";
  const card = surfaceToken
    ? getComputedStyle(document.documentElement).getPropertyValue(surfaceToken)
    : "";
  return {
    fg: wasmColor(theme.foreground),
    bg: wasmColor(card.trim() || theme.background),
    cursor: wasmColor(theme.cursor),
  };
}

/** Hand the view to the mounted native scroll viewport (none while a runtime-owned pane's Tab is hidden). */
export function bindViewport(
  parts: StreamParts,
  view: TerminalView,
  screen: ScreenModel,
  attention: LocalVtAttention,
) {
  const { ports } = parts;
  if (!ports.viewport()) return undefined;
  return ports.attachViewport(view, screen, () =>
    ports.peek ? attention.ownsInput() : attention.ownsGrid(),
  );
}

/** First grid requested when opening a passive Peek before any other viewer owns the PTY. */
export function initialPeekGrid(
  ports: LocalVtPorts,
  drawing: boolean,
  viewport: HTMLElement | null,
): TerminalGrid | undefined {
  if (!ports.peek || ports.peek.takeControlOnOpen || !drawing || !viewport) return;
  const { clientWidth: width, clientHeight: height } = viewport;
  if (!width || !height) return;
  return paneGridFor(
    { width, height },
    measureCell(currentTerminalLook().fontFamily, ports.fontSize()),
  );
}
