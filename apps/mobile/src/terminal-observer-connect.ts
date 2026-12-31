// Terminal observer connection: attaches the observing stream and replays frames into the native surface.
/* oxlint-disable react-hooks/exhaustive-deps -- This hook keeps the original observer effect dependency contract. */
import { markPhase } from "@sigo/relay/channel-client";
import { ReconnectInput, reconnectInputNotice } from "@sigo/terminals/client";
import type { TerminalGrid } from "@sigo/terminals/contract";
import { TERMINAL_RECORDS_PATH } from "@sigo/terminals/contract";
import { useEffect } from "react";
import { AppState } from "react-native";
import { fromByteArray } from "react-native-quick-base64";

import { EnvironmentError } from "./environment-api.ts";
import { AccessRefused } from "./environment/join.ts";
import { InputRejected, openTerminalChannel, TakeRefused } from "./terminal-channel.ts";
import { meterTerminal } from "./terminal-metrics.ts";
import type { ObserverConnectionOptions } from "./terminal-observer-connect-types.ts";
import {
  fitsGrid,
  MobileTerminalResume,
  nativeResizeTimeoutMs,
  waitForParserGrid,
  type Viewer,
} from "./terminal-observer-surface.ts";
import { createTerminalReplay } from "./terminal-replay.ts";
import { viewportSize } from "./terminal-viewport.ts";

export function useTerminalObserverConnection(ctx: ObserverConnectionOptions) {
  const {
    viewer: viewerRef,
    terminal: terminalRef,
    attemptSeq: attemptSeqRef,
    resumeState: resumeStateRef,
    metrics: metricsRef,
    waiting: waitingRef,
    lastFrameAtRef,
    unavailableTries: unavailableTriesRef,
    ready,
    active,
    visible,
    identityMismatch,
    environment,
    environmentState,
    link,
    autoReconnect,
    reconnectToken,
    initializeConnectionGrid,
    currentVisible,
    currentReference,
    syncControl,
    controlChanged,
    continueDirectInput,
    accessRequired,
    setOperationError,
    setViewport,
    setStatus,
    setConnectionProbe,
    setControl,
    setOperation,
    setObservedGrid,
    setLastFrameAt,
    setRetryExhausted,
  } = ctx;

  useEffect(() => {
    if (!ready || !active || environmentState?.phase === "refused" || identityMismatch) {
      if (viewerRef.current) {
        delete viewerRef.current.keys;
        delete viewerRef.current.resend;
      }
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    const attemptId = ++attemptSeqRef.current;
    const prior = resumeStateRef.current;
    if (prior && prior.href !== link.href) prior.queue.reset();
    const retained =
      prior?.href === link.href
        ? prior
        : new MobileTerminalResume(
            link.href,
            new ReconnectInput((reason) => setOperationError(reconnectInputNotice[reason])),
          );
    resumeStateRef.current = retained;
    const connection: Viewer = {
      attemptId,
      signal,
      firstFrameReceived: false,
    };
    retained.follow(connection);
    const mountGrid = initializeConnectionGrid(connection);
    viewerRef.current = connection;
    const appState = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        // Unfocused / backgrounded: stop sending and drop unsent keys instead of buffering until foreground return.
        delete connection.keys;
        delete connection.resend;
        retained.queue.reject();
        controller.abort();
      }
    });

    async function resize(grid: TerminalGrid) {
      const current = metricsRef.current;
      if (!current) throw new Error("Terminal view is not ready yet.");
      if (fitsGrid(current, grid)) return;
      const size = viewportSize(grid, current);
      await new Promise<void>((resolve, reject) => {
        if (signal.aborted) throw new Error("Terminal attachment canceled.");
        const done = (error?: Error) => {
          clearTimeout(timeout);
          signal.removeEventListener("abort", abort);
          waitingRef.current = undefined;
          if (error) reject(error);
          else resolve();
        };
        const abort = () => done(new Error("Terminal attachment canceled."));
        const timeout = setTimeout(
          () => done(new Error("Device cannot display the current terminal size.")),
          nativeResizeTimeoutMs,
        );
        signal.addEventListener("abort", abort, { once: true });
        waitingRef.current = (next) => {
          if (fitsGrid(next, grid)) done();
        };
        setViewport(size);
      });
    }

    let writing = false;
    // A native write can finish after the next viewer opens. Its bytes may already be on screen,
    // so only a full replay can safely replace the parser when a write is interrupted.
    signal.addEventListener(
      "abort",
      () => {
        if (writing) retained.updateCursor(undefined);
      },
      { once: true },
    );

    async function connect() {
      // `ready` waits for the first measured grid, so there is one.
      if (!mountGrid) return;
      setStatus(attemptId === 1 ? "connecting" : "reconnecting");
      setConnectionProbe(false);
      setControl(undefined);
      setOperation(undefined);
      const meter = meterTerminal(TERMINAL_RECORDS_PATH);
      connection.meter = meter;
      signal.addEventListener("abort", () => meter.stop(), { once: true });
      try {
        const opened = currentVisible();
        const cursor = retained.cursor;
        const channel = await openTerminalChannel(
          environment,
          currentReference(),
          mountGrid,
          opened,
          signal,
          cursor,
        );
        if (signal.aborted) return;
        connection.channel = channel;
        if (currentVisible() !== opened) channel.setVisible(!opened);
        const replay = createTerminalReplay();
        let snapshot = true;
        let snapshotBytes = 0;
        let resumeConfirmed = false;
        let resumeEligible = false;
        let resumeWrite = false;
        const { heldGrid } = retained;
        const resumeKeys = (grid: TerminalGrid) => {
          if (!resumeEligible || resumeWrite) return;
          resumeWrite = true;
          const keysWait = retained.queue.pending;
          if (!keysWait && !heldGrid) return;
          if (retained.uncertain || connection.control?.owner !== "none" || !currentVisible()) {
            retained.queue.reject();
            return;
          }
          // Receipts must be consumed by the event loop while this write waits for a guarded take.
          connection.pending = "send";
          if (!keysWait) connection.returningGrid = heldGrid;
          void channel
            .take(grid, true)
            .then(async (taken) => {
              if (signal.aborted || viewerRef.current !== connection) return;
              if (!currentVisible() || taken.owner !== "self") {
                retained.queue.reject();
                return;
              }
              connection.heldEpoch = taken.epoch;
              syncControl(connection);
              const bytes = retained.queue.drain();
              if (bytes.length) await channel.input(taken.epoch, bytes);
            })
            .catch((error: unknown) => {
              if (signal.aborted || viewerRef.current !== connection) return;
              retained.queue.reject();
              // Asked only to keep the size: another device has the terminal now, or the next attention asks again.
              if (!keysWait) return;
              if (
                error instanceof TakeRefused ||
                (error instanceof InputRejected && error.reason !== "outcome_unknown")
              ) {
                setOperationError(reconnectInputNotice.changed);
              } else {
                retained.setUncertain(true);
                setOperationError(
                  "Key input may not have been delivered. Check the terminal before trying again.",
                );
              }
            })
            .finally(() => {
              delete connection.pending;
              if (viewerRef.current === connection && !signal.aborted)
                continueDirectInput(connection);
            });
        };
        let sourceGrid: TerminalGrid | undefined;
        let parserGrid: TerminalGrid | undefined;
        let resetParser = attemptId !== 1;
        /** A resume without a snapshot is live once the size and then the control state arrived. */
        const confirmResume = () => {
          if (!resumeConfirmed || connection.firstFrameReceived) return;
          if (!sourceGrid || !connection.control) return;
          connection.firstFrameReceived = true;
          syncControl(connection);
          resumeKeys({ cols: sourceGrid.cols, rows: sourceGrid.rows });
          retained.setUncertain(false);
          setStatus("observing");
        };
        for await (const event of channel.events) {
          if (signal.aborted) return;
          if (event.kind === "resume_started") {
            retained.updateCursor({ id: event.id, offset: event.offset }, event.snapshot);
            resumeEligible = true;
            resumeConfirmed = !event.snapshot;
            snapshot = event.snapshot;
            if (!snapshot) resetParser = false;
          } else if (event.kind === "control") {
            controlChanged(connection, event);
            if (event.owner === "other") retained.heldGrid = undefined;
            confirmResume();
          } else if (event.kind === "resize") {
            sourceGrid = event;
            if (!fitsGrid(parserGrid, event)) parserGrid = undefined;
            if (!resetParser) {
              await resize(event);
              if (signal.aborted) return;
              if (connection.firstFrameReceived) setObservedGrid(metricsRef.current);
              confirmResume();
            }
          } else if (event.kind === "moved") {
            const { cols, rows } = event;
            if (fitsGrid(connection.targetGrid, event)) delete connection.movedPty;
            else connection.movedPty = { cols, rows };
          } else if (event.kind === "data") {
            if (!sourceGrid) throw new Error("Environment has not sent terminal size yet.");
            if (event.data.length === 0) continue;
            snapshotBytes += event.data.length;
            const decoded = atob(fromByteArray(event.data));
            let data = snapshot ? replay.receive(decoded) : decoded;
            if (data === undefined) continue;
            const surface = terminalRef.current;
            if (!surface) return;
            if (resetParser) await resize(sourceGrid);
            if (!fitsGrid(parserGrid, sourceGrid)) {
              // The view can report its new size before Ghostty resizes the parser.
              await waitForParserGrid(surface, sourceGrid, signal);
              if (signal.aborted || viewerRef.current !== connection) return;
              parserGrid = sourceGrid;
            }
            if (resetParser) {
              // Replace the parser's scrollback with the fresh core replay.
              data = "\x1bc" + data;
              resetParser = false;
            }
            // Preserve byte order and cap each bridge write at 48 KiB.
            for (let offset = 0; offset < data.length; offset += 49152) {
              if (signal.aborted || viewerRef.current !== connection) return;
              const chunk = data.slice(offset, offset + 49152);
              writing = true;
              try {
                await surface.write(btoa(chunk));
              } catch (error) {
                if (!signal.aborted) retained.updateCursor(undefined);
                throw error;
              } finally {
                writing = false;
              }
              if (signal.aborted || viewerRef.current !== connection) return;
              if (!snapshot) retained.advance(chunk.length);
            }
            if (snapshot) {
              retained.advance(snapshotBytes);
              retained.confirmSnapshot();
              resumeKeys({ cols: sourceGrid.cols, rows: sourceGrid.rows });
              retained.setUncertain(false);
            }
            snapshotBytes = 0;
            meter.output();
            if (signal.aborted || viewerRef.current !== connection) return;
            setObservedGrid(metricsRef.current);
            const isFirstFrame = !connection.firstFrameReceived;
            connection.firstFrameReceived = true;
            // Control taken before the first screen counts from now on.
            if (isFirstFrame) syncControl(connection);
            lastFrameAtRef.current = Date.now();
            if (isFirstFrame) {
              setLastFrameAt(lastFrameAtRef.current);
              if (__DEV__ && environment.access)
                markPhase(environment.access.scope.environmentId, "terminal-first-frame");
            }
            if (unavailableTriesRef.current > 0) {
              unavailableTriesRef.current = 0;
              setRetryExhausted(false);
            }
            setStatus("observing");
          }
        }
        if (signal.aborted || viewerRef.current !== connection) return;
        if (connection.keys?.length) setOperationError(reconnectInputNotice.changed);
        if (connection.pending === "send") retained.setUncertain(true);
        delete connection.keys;
        delete connection.resend;
        setControl(undefined);
        setOperation(undefined);
        setLastFrameAt(lastFrameAtRef.current);
        setStatus("disconnected");
        // Host daemon closes the stream cleanly on revocation without a 401; re-probe join with credentials and route to the refusal screen only on actual denial.
        setConnectionProbe(true);
        try {
          await environment.join(AbortSignal.any([signal, AbortSignal.timeout(4_000)]));
        } catch (cause) {
          if (signal.aborted || viewerRef.current !== connection) return;
          if (cause instanceof EnvironmentError && cause.status === 401) {
            accessRequired();
            return;
          }
          if (cause instanceof AccessRefused) {
            accessRequired(cause.reason);
            return;
          }
          // Network failures remain disconnects; keep the disconnected state.
        } finally {
          if (!signal.aborted && viewerRef.current === connection) setConnectionProbe(false);
        }
      } catch (cause) {
        if (signal.aborted || viewerRef.current !== connection) return;
        if (connection.keys?.length) setOperationError(reconnectInputNotice.changed);
        if (connection.pending === "send") retained.setUncertain(true);
        delete connection.keys;
        delete connection.resend;
        setControl(undefined);
        setOperation(undefined);
        setLastFrameAt(lastFrameAtRef.current);
        if (cause instanceof EnvironmentError && cause.status === 401) {
          accessRequired();
          return;
        }
        if (cause instanceof AccessRefused) {
          accessRequired(cause.reason);
          return;
        }
        // 404 means the terminalRef is gone; network/Relay errors with a prior frame count as disconnected, using "failed" only when initial connect fails.
        if (cause instanceof EnvironmentError && cause.status === 404) {
          retained.queue.reject();
          retained.updateCursor(undefined);
          unavailableTriesRef.current += 1;
          setRetryExhausted(unavailableTriesRef.current > 1);
        }
        setStatus(
          cause instanceof EnvironmentError && cause.status === 404
            ? "unavailable"
            : lastFrameAtRef.current !== undefined
              ? "disconnected"
              : "failed",
        );
      } finally {
        controller.abort();
      }
    }

    void connect();
    return () => {
      controller.abort();
      appState.remove();
      if (connection.pending === "send") retained.setUncertain(true);
      if (viewerRef.current === connection) viewerRef.current = undefined;
    };
  }, [
    active,
    autoReconnect,
    environment,
    environmentState?.phase,
    identityMismatch,
    link.href,
    ready,
    reconnectToken,
  ]);

  useEffect(() => () => resumeStateRef.current?.queue.reset(), []);
  useEffect(() => {
    if (!active || !visible || identityMismatch) resumeStateRef.current?.queue.reject();
  }, [active, visible, identityMismatch]);
}
