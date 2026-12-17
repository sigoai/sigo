// Wiring hooks of a terminal observation pane (terminal-observer.tsx):
// - per ownership mode (ADR-0049): runtime-owned layout panes adopt their WorkbenchTerminalSession while mounted; self-owned
//   standalone panes register themselves as paste/focus targets (runtime-owned terminals register with the runtime, shown or not);
// - the terminal view attachment (viewport, clipboard, search) and Terminal Peek input while loading.
import type { TerminalView } from "@sigo/terminal-view";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";

import { useLoadingPeekInput } from "./peek/use-loading-peek-input.ts";
import { captureTerminalAttachment, registerTerminalPaneTarget } from "./terminal-pane-targets.ts";
import type {
  ShellAdoption,
  TerminalShell,
  WorkbenchTerminalSession,
} from "./terminal-runtime/workbench-terminal-session.ts";
import type { ViewerConnection } from "./terminal-session-types.ts";
import type { AttachTerminalViewport } from "./terminal-viewport.ts";
import type { WorkbenchStores } from "./workbench-stores.tsx";

/**
 * Adopt the runtime session while this card is mounted: its view moves under the returned anchor and binds this viewport in the
 * same commit, so a Tab switch draws the new scene without waiting for a connection. `shell` is read on every commit to push
 * fresh shell values (visibility, font, loss) to the adopted session.
 */
export function useShellAdoption(
  session: WorkbenchTerminalSession | undefined,
  hostRef: RefObject<HTMLDivElement | null>,
  shell: (anchor: HTMLDivElement | null) => TerminalShell | undefined,
): RefObject<HTMLDivElement | null> {
  const anchor = useRef<HTMLDivElement>(null);
  const adoption = useRef<ShellAdoption | undefined>(undefined);
  const shellNow = useEffectEvent(() => shell(anchor.current));
  useLayoutEffect(() => {
    const current = shellNow();
    if (!session || !current) return;
    hostRef.current = session.host;
    const adopted = session.adopt(current);
    adoption.current = adopted;
    return () => {
      if (adoption.current === adopted) adoption.current = undefined;
      adopted.release();
      if (hostRef.current === session.host) hostRef.current = null;
    };
  }, [session, hostRef]);
  useLayoutEffect(() => {
    const current = shell(anchor.current);
    if (current) adoption.current?.update(current);
  });
  return anchor;
}

/** Register a self-owned live terminal pane so Peek selection & Files rail actions can target it with guarded paste (SIGO-431). */
export function useStandaloneTerminalTarget({
  stores,
  enabled,
  reference,
  paneId,
  title,
  accessSignal,
  connection,
  focus,
}: {
  stores: WorkbenchStores | undefined;
  /** False for Peek, runtime-owned, and exited terminals. */
  enabled: boolean;
  reference: TerminalReference;
  paneId: string | undefined;
  title: string;
  accessSignal: AbortSignal | undefined;
  connection: RefObject<ViewerConnection | null>;
  focus: () => void;
}) {
  const { environmentId, coreId, terminalId: address } = reference;
  const focusNow = useEffectEvent(focus);
  useEffect(() => {
    if (!stores || !enabled || !address || accessSignal?.aborted) return;
    const unregister = registerTerminalPaneTarget(stores, {
      reference: { environmentId, coreId, terminalId: address },
      paneId,
      title,
      getControlSnapshot: () =>
        connection.current?.localVt?.controlSnapshot() ?? { owner: "none", epoch: 0 },
      captureAttachment: () => captureTerminalAttachment(connection),
      guardedPaste: (text, options) => {
        const localVt = connection.current?.localVt;
        if (!localVt) return Promise.resolve({ status: "aborted", reason: "unavailable" });
        return localVt.guardedPaste(text, options);
      },
      bindFileUpload: (expected, signal) =>
        connection.current?.localVt?.bindFileUpload(expected, signal),
      focus: () => focusNow(),
    });
    accessSignal?.addEventListener("abort", unregister, { once: true });
    return () => {
      accessSignal?.removeEventListener("abort", unregister);
      unregister();
    };
  }, [environmentId, coreId, address, paneId, title, enabled, stores, accessSignal, connection]);
}

/** Attach the terminal view to the viewport, clipboard, and search; the returned handle detaches all three. */
export function useViewportAttachment(
  attach: AttachTerminalViewport,
  attachClipboard: (view: TerminalView) => () => void,
  attachSearch: (view: TerminalView) => () => void,
  inputEnabled: boolean,
): AttachTerminalViewport {
  return useEffectEvent<AttachTerminalViewport>((view, historyRows, ownsGrid) => {
    view.setInputEnabled(inputEnabled);
    const detachViewport = attach(view, historyRows, ownsGrid);
    const detachClipboard = attachClipboard(view);
    const detachSearch = attachSearch(view);
    return {
      rememberReflow: (cols) => detachViewport?.rememberReflow(cols),
      historySynced: () => detachViewport?.historySynced(),
      commitGrid(original) {
        detachViewport?.commitGrid(original);
      },
      reveal: () => detachViewport?.reveal(),
      screenScale: () => detachViewport?.screenScale() ?? 1,
      dispose() {
        detachSearch();
        detachClipboard();
        detachViewport?.dispose();
      },
    };
  });
}

/** Terminal Peek input: buffer keys typed while the first frame loads, and enter input once ready if the sheet holds focus. */
export function usePeekInput({
  peek,
  viewport,
  connection,
  canInput,
  connecting,
  viewing,
  visible,
  enter,
}: {
  peek:
    | {
        readonly focusRoot: RefObject<HTMLElement | null>;
        readonly ready: boolean;
        readonly takeControlOnOpen?: boolean | undefined;
      }
    | undefined;
  viewport: RefObject<HTMLDivElement | null>;
  connection: RefObject<ViewerConnection | null>;
  canInput: boolean;
  connecting: boolean;
  viewing: boolean;
  visible: boolean;
  enter: () => void;
}) {
  useLoadingPeekInput(
    peek?.focusRoot,
    viewport,
    connection,
    canInput && !peek?.ready && (connecting || viewing),
    canInput && Boolean(peek?.ready) && viewing,
  );
  const focusInput = useEffectEvent(() => {
    if (
      peek?.focusRoot.current === document.activeElement ||
      (peek?.takeControlOnOpen && viewport.current === document.activeElement)
    )
      enter();
  });
  useEffect(() => {
    if (peek?.ready && viewing && visible) focusInput();
  }, [peek, viewing, visible]);
}
