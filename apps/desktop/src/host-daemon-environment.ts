import {
  CoreManagementService,
  CorePowerEventKind as ProtoCorePowerEventKind,
  NotificationsService,
  TerminalDirectoryService,
} from "@sigo/daemon-protocol";
import type {
  AccountLinkStatus,
  CorePowerEventKind,
  LocalEnvironment,
} from "@sigo/environment/contract";
import { decodeProtoAccountLinkStatus } from "@sigo/environment/proto-hello";
import type { HandoffFocus, HandoffPresence, TerminalReference } from "@sigo/terminals/contract";

import type { DesktopUnixDaemonConnection } from "./unix-daemon-connection.ts";

// Every main-process call to this Computer's Host daemon: typed Protobuf RPCs over the shared Unix socket session (ADR-0083).
// The main process never reads or writes the Environment state directory (ADR-0014). Account linking shares its implementation
// with the local page and `sigo login`; once linked, Host daemon reconnects to Relay on its own.

/** Default time limit for a call, including Account linking (Host daemon waits at most 10s for the Account Service). */
const CALL_TIMEOUT_MS = 20_000;

/** This Computer's Environment, called as the Local owner over Desktop's shared Unix socket connection. */
export class HostDaemonEnvironment {
  readonly #daemon: Pick<DesktopUnixDaemonConnection, "unary">;
  #local: Promise<LocalEnvironment> | undefined;

  constructor(daemon: Pick<DesktopUnixDaemonConnection, "unary">) {
    this.#daemon = daemon;
  }

  /** Environment ID and name: immutable per state directory, cached once fetched; failures are not cached and will be retried next time. */
  local(): Promise<LocalEnvironment> {
    this.#local ??= this.#daemon
      .unary(
        CoreManagementService.method.getLocalEnvironment,
        {},
        AbortSignal.timeout(CALL_TIMEOUT_MS),
      )
      .then(({ id, name }) => ({ id, name }))
      .catch((error: unknown) => {
        this.#local = undefined;
        throw error;
      });
    return this.#local;
  }

  /** Copies a screenshot into the terminal's core and returns the path the terminal can read. */
  async stageScreenshot(
    target: TerminalReference,
    name: string,
    data: Uint8Array,
    signal: AbortSignal,
  ): Promise<string> {
    const { path } = await this.#daemon.unary(
      TerminalDirectoryService.method.stageScreenshot,
      { target, name, data },
      signal,
    );
    return path;
  }

  /** The Account currently linked to this Computer (`linked`) and the result of the latest link attempt. */
  async linkStatus(signal: AbortSignal): Promise<AccountLinkStatus> {
    const { linked, login } = await this.#daemon.unary(
      CoreManagementService.method.getAccountLinkStatus,
      {},
      signal,
    );
    return decodeProtoAccountLinkStatus(linked, login);
  }

  /** Link this Computer to the Account using the desktop Account session; by the time this responds, the attempt has finished and Host daemon is already reconnecting to Relay if linked. */
  async link(service: URL, bearer: string): Promise<AccountLinkStatus> {
    const { linked, login } = await this.#daemon.unary(
      CoreManagementService.method.linkAccount,
      { service: service.origin, bearer },
      AbortSignal.timeout(CALL_TIMEOUT_MS),
    );
    return decodeProtoAccountLinkStatus(linked, login);
  }

  /** Report whether the user is away from this Computer (ADR-0007). */
  async reportPresence(
    { away, at }: HandoffPresence,
    signal: AbortSignal = AbortSignal.timeout(CALL_TIMEOUT_MS),
  ): Promise<void> {
    await this.#daemon.unary(
      NotificationsService.method.reportHandoffPresence,
      { away, at },
      signal,
    );
  }

  /** Report the terminal focused in the workbench window, or that none is. */
  async reportFocus(
    { terminal, since }: HandoffFocus,
    signal: AbortSignal = AbortSignal.timeout(CALL_TIMEOUT_MS),
  ): Promise<void> {
    await this.#daemon.unary(
      NotificationsService.method.reportHandoffFocus,
      { ...(terminal && { terminal }), since },
      signal,
    );
  }

  /** Report system suspend or resume so Host daemon pauses heartbeats and checks the local core again on wake (SIGO-257). */
  async reportCorePower(
    event: CorePowerEventKind,
    at: number,
    signal: AbortSignal = AbortSignal.timeout(CALL_TIMEOUT_MS),
  ): Promise<void> {
    await this.#daemon.unary(
      CoreManagementService.method.reportCorePower,
      {
        event:
          event === "suspend" ? ProtoCorePowerEventKind.SUSPEND : ProtoCorePowerEventKind.RESUME,
        atMs: at,
      },
      signal,
    );
  }
}
