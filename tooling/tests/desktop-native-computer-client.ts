import { z } from "zod";

import type { NativeDesktopClient } from "./desktop-native-fixture.ts";

export const computerSnapshotSchema = z.object({
  servicePhase: z.string(),
  startupRecovery: z.boolean(),
  canUpdateComputer: z.boolean(),
  incompatibleDaemonVersion: z.string(),
  actionError: z.string(),
  daemonHolder: z.string(),
  daemonPid: z.number(),
  transportBannerVisible: z.boolean(),
  plannedRestartInFlight: z.boolean(),
  corePhase: z.string(),
  coreSocket: z.string(),
  coreSourceKind: z.string(),
  coreCount: z.number(),
  directoryFreshness: z.string(),
  powerState: z.string(),
  inputAllowed: z.boolean(),
  startupFailureVersion: z.string(),
  startupFailureCode: z.string(),
  startupFailureMessage: z.string(),
  startupFailureCount: z.number(),
  startupFailureAtMs: z.number(),
  degradedCount: z.number(),
  degradedSummary: z.string(),
  openAtLogin: z.boolean(),
  loginItemPolicy: z.string(),
  loginItemIssue: z.string(),
  startedHidden: z.boolean(),
  windowOpen: z.boolean(),
  trayStatus: z.string(),
  directoryEventCount: z.number(),
  revision: z.number(),
});

export type ComputerSnapshot = z.infer<typeof computerSnapshotSchema>;

export const loginItemSnapshotSchema = z.object({
  openAtLogin: z.boolean(),
  policy: z.string(),
  issue: z.string(),
  startedHidden: z.boolean(),
  windowOpen: z.boolean(),
  stubbed: z.boolean(),
});

export type LoginItemSnapshot = z.infer<typeof loginItemSnapshotSchema>;

export const processInfoSchema = z.object({
  appPid: z.number(),
  managedDaemonPid: z.number().nullable(),
  activeDaemonPid: z.number().nullable(),
  daemonHolder: z.string(),
});

export type ProcessInfo = z.infer<typeof processInfoSchema>;

export const coreStateSchema = z.object({
  current: z.object({
    source: z.object({
      kind: z.string(),
      sockets: z.array(z.string()),
    }),
    state: z.string(),
    coreIds: z.array(z.string()),
  }),
  candidates: z.array(
    z.object({
      socket: z.string(),
      state: z.string(),
      coreId: z.string().nullable(),
      terminals: z.number().nullable(),
    }),
  ),
});

export type CoreState = z.infer<typeof coreStateSchema>;

export const coreLogEntrySchema = z.object({
  atMs: z.number(),
  kind: z.string(),
  detail: z.string(),
  scope: z.string().nullable(),
  stage: z.string().nullable(),
  code: z.string().nullable(),
  durationMs: z.number().nullable(),
  attempt: z.number().nullable(),
  generation: z.number().nullable(),
  outcome: z.string().nullable(),
});

export type CoreLogEntry = z.infer<typeof coreLogEntrySchema>;

/** Typed SIGO-1054 automation seam helper wrapping `NativeDesktopClient`. */
export function computerClient(client: NativeDesktopClient) {
  return {
    async daemonPrepareRestart(nextExecutable?: string) {
      return z
        .object({
          newPid: z.number(),
          transferredStreams: z.number(),
          listenerInherited: z.boolean(),
        })
        .parse(
          await client.call("daemon.prepareRestart", nextExecutable ? { nextExecutable } : {}),
        );
    },

    async daemonProcessInfo(): Promise<ProcessInfo> {
      return processInfoSchema.parse(await client.call("daemon.processInfo"));
    },

    async daemonHostStatus() {
      return z
        .object({
          host: z.string(),
          pid: z.number(),
          startedAtMs: z.number(),
          appVersion: z.string(),
        })
        .parse(await client.call("daemon.hostStatus"));
    },

    async computerSnapshot(): Promise<ComputerSnapshot> {
      return computerSnapshotSchema.parse(await client.call("computer.snapshot"));
    },

    async computerSync(): Promise<ComputerSnapshot> {
      return computerSnapshotSchema.parse(await client.call("computer.sync"));
    },

    async computerDegraded() {
      const res = z
        .object({
          modules: z.array(
            z.object({
              module: z.string(),
              code: z.number(),
              message: z.string(),
              recoveryAction: z.string(),
            }),
          ),
        })
        .parse(await client.call("computer.degraded"));
      return res.modules;
    },

    async computerInterruptionNotices(): Promise<string[]> {
      const res = z
        .object({ notices: z.array(z.string()) })
        .parse(await client.call("computer.interruptionNotices"));
      return res.notices;
    },

    async clearInterruptionNotices(): Promise<void> {
      await client.call("computer.clearInterruptionNotices");
    },

    async computerGoOffline(): Promise<ComputerSnapshot> {
      return computerSnapshotSchema.parse(await client.call("computer.goOffline"));
    },

    async computerGoOnline(): Promise<ComputerSnapshot> {
      return computerSnapshotSchema.parse(await client.call("computer.goOnline"));
    },

    async computerUpdateComputer(): Promise<ComputerSnapshot> {
      return computerSnapshotSchema.parse(await client.call("computer.updateComputer"));
    },

    async computerRemoveSigo(): Promise<ComputerSnapshot> {
      return computerSnapshotSchema.parse(await client.call("computer.removeSigo"));
    },

    async computerRetry(): Promise<ComputerSnapshot> {
      return computerSnapshotSchema.parse(await client.call("computer.retry"));
    },

    async computerActivateWindow(): Promise<ComputerSnapshot> {
      return computerSnapshotSchema.parse(await client.call("computer.activateWindow"));
    },

    async computerCloseWindow(): Promise<ComputerSnapshot> {
      return computerSnapshotSchema.parse(await client.call("computer.closeWindow"));
    },

    async coreLocalEnvironment() {
      return z
        .object({ id: z.string(), name: z.string() })
        .parse(await client.call("core.localEnvironment"));
    },

    async coreState(): Promise<CoreState> {
      return coreStateSchema.parse(await client.call("core.state"));
    },

    async coreSelect(socket: string): Promise<string> {
      const res = z
        .object({ outcome: z.string() })
        .parse(await client.call("core.select", { socket }));
      return res.outcome;
    },

    async coreLog(): Promise<CoreLogEntry[]> {
      const res = z
        .object({ entries: z.array(coreLogEntrySchema) })
        .parse(await client.call("core.log"));
      return res.entries;
    },

    async corePower(event: "suspend" | "resume", atMs?: number) {
      return z.object({ ok: z.boolean(), state: z.string() }).parse(
        await client.call("core.power", {
          event,
          ...(atMs !== undefined && { atMs }),
        }),
      );
    },

    async coreAdvanceEvent(
      event:
        | "disconnect"
        | "tick"
        | "retry"
        | "reachable"
        | "notFound"
        | "directoryTimeout"
        | "directoryRecovered",
    ): Promise<ComputerSnapshot> {
      return computerSnapshotSchema.parse(await client.call("core.advanceEvent", { event }));
    },

    async loginItemSnapshot(): Promise<LoginItemSnapshot> {
      return loginItemSnapshotSchema.parse(await client.call("test.loginItem.get"));
    },

    async setLoginItemRaw(openAtLogin: unknown): Promise<unknown> {
      return client.call("test.loginItem.set", { openAtLogin });
    },

    async setQuitDialogAnswer(answer: "quit" | "cancel" | null): Promise<void> {
      await client.call("test.quitDialog.setAnswer", { answer });
    },

    async requestQuitWithOutcome(force = false) {
      return z
        .object({
          ok: z.boolean(),
          quit: z.boolean(),
          stopManagedDaemon: z.boolean().optional(),
          dialogId: z.number().optional(),
          message: z.string().optional(),
        })
        .parse(await client.call("app.quit", { force }));
    },
  };
}
