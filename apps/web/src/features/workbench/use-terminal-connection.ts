import type { ControlHolder, TerminalGrid, TerminalReference } from "@sigo/terminals/contract";
import type { Dispatch, RefObject, SetStateAction } from "react";
import { useContext, useEffect, useEffectEvent, useLayoutEffect, useRef } from "react";
// Connection effects for a terminal observation pane: one effect creates the session, another tracks visibility.
// Components only hold the session ref; logic lives in terminal-session.ts.

import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { environmentKey, type EnvironmentClient } from "../environment/environment-api.ts";
import { requestOpenFilePeek } from "../files/file-pane-requests.ts";
import { createTerminalFileLinkAction } from "../files/terminal-file-links.ts";
import type {
  PeekSessionPolicy,
  TakeoverNotice,
  ViewerConnection,
  ViewStatus,
} from "./terminal-session-types.ts";
import { startTerminalSession, type TerminalSession } from "./terminal-session.ts";
import type { AttachTerminalViewport } from "./terminal-viewport.ts";
import { WindowSceneContext } from "./window-scene.ts";
import { useOptionalWorkbenchStores } from "./workbench-stores.tsx";

export interface TerminalConnectionOptions {
  client: EnvironmentClient;
  reference: TerminalReference;
  title?: string | undefined;
  computerName?: string | undefined;
  host: RefObject<HTMLDivElement | null>;
  viewport: RefObject<HTMLDivElement | null>;
  connection: RefObject<ViewerConnection | null>;
  visible: boolean;
  preparing: boolean;
  peek?: (PeekSessionPolicy & { onGrid(grid: TerminalGrid | undefined): void }) | undefined;
  /** Dependent core or machine target lost (SIGO-257/259): keep the last frame and pause input. */
  coreLost: boolean;
  /** This mount is an automatic reattach after disconnect recovery: follow takeover arbitration without stealing control held by another device (SIGO-257). */
  recovery: boolean;
  fontSize: number;
  fontFamily: string;
  exited: boolean;
  attempt: number;
  setAttempt: Dispatch<SetStateAction<number>>;
  setStatus: (status: ViewStatus) => void;
  setGrid: (grid: TerminalGrid | undefined) => void;
  setError: Dispatch<SetStateAction<string>>;
  setNotice: Dispatch<SetStateAction<TakeoverNotice | undefined>>;
  /** Recovery gate (SIGO-257): true until the new first frame and current control state are ready. */
  setRecoveryGated?: ((gated: boolean) => void) | undefined;
  reportViewers: (viewers: readonly ControlHolder[]) => void;
  /** Report timestamp whenever a new frame renders (shown by the disconnect banner as the last frame time). */
  onFrame?: ((at: number) => void) | undefined;
  attachViewport: AttachTerminalViewport;
  onConnectionEnd: () => void;
}

export function useTerminalConnection(
  options: TerminalConnectionOptions,
): RefObject<TerminalSession | null> {
  const {
    client,
    reference,
    title,
    computerName,
    host,
    viewport,
    connection,
    visible,
    preparing,
    peek,
    coreLost,
    recovery,
    fontSize,
    fontFamily,
    exited,
    attempt,
    setAttempt,
    setStatus,
    setGrid,
    setError,
    setNotice,
    setRecoveryGated,
    reportViewers,
    onFrame,
    attachViewport,
    onConnectionEnd,
  } = options;
  const { environmentId, coreId, terminalId: address } = reference;
  const stores = useOptionalWorkbenchStores();
  const windowScene = useContext(WindowSceneContext);
  const desktopBridge = useDesktopBridge();
  const session = useRef<TerminalSession | null>(null);

  const isPeek = Boolean(peek);
  const peekTakeControlOnOpen = Boolean(peek?.takeControlOnOpen);
  const titleNow = useEffectEvent(() => title);
  const computerNameNow = useEffectEvent(() => computerName);
  const preparationAtMount = useEffectEvent(() => preparing);
  const reportPeekReady = useEffectEvent(() => peek?.onReady());
  const visibilityAtMount = useEffectEvent(() => visible);
  const coreLostNow = useEffectEvent(() => coreLost);
  const recoveryAtMount = useEffectEvent(() => recovery);
  const recoveryGatedNow = useEffectEvent((gated: boolean) => setRecoveryGated?.(gated));
  const connectionEnded = useEffectEvent(onConnectionEnd);
  const reportOwnership = useEffectEvent((owned: boolean) => peek?.onOwnership(owned));
  const reportPeekGrid = useEffectEvent((grid: TerminalGrid | undefined) => peek?.onGrid(grid));
  const reportPeekEnd = useEffectEvent((retained: boolean) => {
    peek?.onEnd(retained);
    if (retained) onConnectionEnd();
  });
  const onFrameNow = useEffectEvent((at: number) => onFrame?.(at));
  const fontSizeAtMount = useEffectEvent(() => fontSize);
  const fontFamilyAtMount = useEffectEvent(() => fontFamily);
  const exitedAtMount = useEffectEvent(() => exited);

  // Connection and input: build connection object, attach viewport, and wire data channel (ADR-0028).
  useEffect(() => {
    if (!host.current || exitedAtMount()) return;
    const key = JSON.stringify([environmentKey(client.target), coreId, address]);
    // Layout and Peek can receive the new layout in separate commits. Release the Peek's observer
    // before mounting its replacement even if the dialog has yet to leave the DOM.
    const peekObservers = stores?.attachments.peekObservers;
    peekObservers?.get(key)?.();
    const current = startTerminalSession({
      client,
      windowScene,
      reference: { environmentId, coreId, terminalId: address },
      fileLinks: createTerminalFileLinkAction({
        openPeek: (target) => requestOpenFilePeek(stores, target),
        client,
        desktopBridge,
        reference: { environmentId, coreId, terminalId: address },
        computerName: () => computerNameNow(),
        terminalTitle: () => titleNow(),
      }),
      host: () => host.current,
      viewport: () => viewport.current,
      connection,
      visible: () => visibilityAtMount(),
      preparing: () => preparationAtMount(),
      ...(isPeek && {
        peek: {
          onOwnership: (owned) => reportOwnership(owned),
          onEnd: (retained) => reportPeekEnd(retained),
          onReady: () => reportPeekReady(),
          ...(peekTakeControlOnOpen && { takeControlOnOpen: true }),
        },
      }),
      coreLost: () => coreLostNow(),
      recovery: recoveryAtMount(),
      fontSize: () => fontSizeAtMount(),
      fontFamily: () => fontFamilyAtMount(),
      setAttempt,
      setStatus,
      setGrid(grid) {
        setGrid(grid);
        if (isPeek) reportPeekGrid(grid);
      },
      setError,
      setNotice,
      setRecoveryGated: (gated) => recoveryGatedNow(gated),
      reportViewers,
      onFrame: (at) => onFrameNow(at),
      attachViewport,
      onConnectionEnd: () => connectionEnded(),
    });
    session.current = current;
    if (isPeek) peekObservers?.set(key, dispose);
    return dispose;

    function dispose() {
      if (session.current !== current) return;
      session.current = null;
      if (peekObservers?.get(key) === dispose) peekObservers.delete(key);
      current.dispose();
    }
    // Effect Events are excluded from deps per React rules; including them rebuilds the connection every render (638 subscriptions observed).
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reportViewers is an Effect Event and must not retrigger this effect
  }, [
    client,
    desktopBridge,
    windowScene,
    stores,
    environmentId,
    coreId,
    address,
    isPeek,
    peekTakeControlOnOpen,
    attempt,
    host,
    viewport,
    connection,
    setAttempt,
    setStatus,
    setGrid,
    setError,
    setNotice,
  ]);

  // Visibility: exit input when hidden; gain attention when shown (session takes control over the data channel).
  const applyVisibility = useEffectEvent(() => session.current?.applyVisibility());
  useLayoutEffect(() => {
    applyVisibility();
  }, [visible, preparing]);

  // Core or machine target lost: drop focus and pending input (parent remounts via key upon recovery).
  const applyCoreLost = useEffectEvent(() => session.current?.applyCoreLost());
  useEffect(() => {
    applyCoreLost();
  }, [coreLost]);

  return session;
}
