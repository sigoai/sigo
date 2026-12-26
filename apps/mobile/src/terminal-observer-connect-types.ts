import type { TerminalGrid } from "@sigo/terminals/contract";
import { type MutableRefObject } from "react";

import type { TerminalPaneStatus } from "./environment/connection-scope.ts";
import type { EnvironmentConnection } from "./environment/connection.ts";
import type { MobileEnvironmentProjectionState } from "./environment/environment-projection.ts";
import { type AccessRefusal } from "./environment/join.ts";
import { type ChannelControl } from "./terminal-channel.ts";
import type { TerminalLink } from "./terminal-link.ts";
import type { ObserverFrame } from "./terminal-observer-frame.ts";
import {
  MobileTerminalResume,
  type GridMetrics,
  type ObserverControlState,
  type TerminalSurface,
  type Viewer,
} from "./terminal-observer-surface.ts";
import type { Operation } from "./terminal-observer-surface.ts";

export interface ObserverConnectionOptions {
  readonly viewer: MutableRefObject<Viewer | undefined>;
  readonly terminal: MutableRefObject<TerminalSurface | null>;
  readonly attemptSeq: MutableRefObject<number>;
  readonly resumeState: MutableRefObject<MobileTerminalResume | undefined>;
  readonly metrics: MutableRefObject<GridMetrics | undefined>;
  readonly waiting: MutableRefObject<((metrics: GridMetrics) => void) | undefined>;
  readonly lastFrameAtRef: MutableRefObject<number | undefined>;
  readonly unavailableTries: MutableRefObject<number>;
  /** The view has been measured once; without a grid nothing mounts (ADR-0095). */
  readonly ready: boolean;
  readonly active: boolean;
  readonly visible: boolean;
  readonly identityMismatch: boolean;
  readonly environment: EnvironmentConnection;
  readonly environmentState: MobileEnvironmentProjectionState | undefined;
  readonly link: TerminalLink;
  readonly autoReconnect: number;
  readonly reconnectToken: number;
  /** Measures for a new connection. Returns the grid to mount with: the one measured last, also while the frame is covered. */
  readonly initializeConnectionGrid: (connection: Viewer) => TerminalGrid | undefined;
  readonly currentVisible: () => boolean;
  readonly currentReference: () => TerminalLink["reference"];
  readonly syncControl: (connection: Viewer) => void;
  readonly controlChanged: (connection: Viewer, event: ChannelControl) => void;
  readonly continueDirectInput: (connection: Viewer) => void;
  readonly accessRequired: (reason?: AccessRefusal) => void;
  readonly setOperationError: (message: string) => void;
  readonly setViewport: (value: { width: number; height: number }) => void;
  readonly setStatus: (status: TerminalPaneStatus) => void;
  readonly setConnectionProbe: (value: boolean) => void;
  readonly setControl: (control: ObserverControlState | undefined) => void;
  readonly setOperation: (operation: Operation | undefined) => void;
  readonly setObservedGrid: (metrics: GridMetrics | undefined) => void;
  readonly setLastFrameAt: (value: number | undefined) => void;
  readonly setRetryExhausted: (value: boolean) => void;
  readonly setObserverFrame: (frame: ObserverFrame | undefined) => void;
}
