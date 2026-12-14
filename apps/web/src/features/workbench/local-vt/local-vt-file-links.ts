import type { TerminalFileLink } from "@sigo/terminal-view";

import { terminalClipboardWrite } from "../terminal-clipboard.ts";
import type { LocalMount } from "./local-channel.ts";
import type { LocalVtPorts } from "./local-vt-link.ts";

// File-link checks and clipboard writes for a local terminal pane: both are gated on the pane still being the
// live foreground mount, and file links wait for the first screen so the path exists.

export interface FileLinkInput {
  readonly ports: LocalVtPorts;
  readonly mount: () => LocalMount | undefined;
  readonly mountSignal: () => AbortSignal | undefined;
  readonly firstScreen: () => boolean;
  readonly firstScreenWaiters: (() => void)[];
}

export async function terminalFileRequest(
  input: FileLinkInput,
  action: "check" | "open",
  link: TerminalFileLink,
  callerSignal?: AbortSignal,
): Promise<boolean> {
  const { ports } = input;
  const mount = input.mount();
  const mountSignal = input.mountSignal();
  if (
    !ports.fileLinks ||
    !mount ||
    !mountSignal ||
    !ports.viewer.visible ||
    ports.signal.aborted ||
    ports.inputPaused?.()
  )
    return false;
  const signals = [ports.signal, mountSignal, ...(callerSignal ? [callerSignal] : [])];
  const combined = AbortSignal.any(signals);
  if (!input.firstScreen()) {
    await new Promise<void>((resolve) => {
      if (input.firstScreen() || combined.aborted) {
        resolve();
        return;
      }
      const finish = () => {
        combined.removeEventListener("abort", finish);
        resolve();
      };
      combined.addEventListener("abort", finish, { once: true });
      input.firstScreenWaiters.push(finish);
    });
    if (
      combined.aborted ||
      !input.firstScreen() ||
      mount !== input.mount() ||
      !ports.viewer.visible
    ) {
      return false;
    }
  }
  const allowed = await ports.fileLinks(action, link, combined);
  return allowed && !combined.aborted && mount === input.mount() && ports.viewer.visible;
}

/** Write program-requested clipboard text only when this pane is focused and visible. */
export function writeTerminalClipboard(ports: LocalVtPorts, text: string) {
  const { viewer, host } = ports;
  const allowed = terminalClipboardWrite(text, {
    paneFocused: viewer.terminal?.hasFocus() ?? false,
    windowFocused: document.hasFocus(),
    visible: viewer.visible && !host()?.closest("[hidden]"),
  });
  // Ignore clipboard write failure (browser denied permission) silently: the program receives no ack anyway.
  if (allowed !== undefined) void navigator.clipboard?.writeText(allowed).catch(() => undefined);
}
