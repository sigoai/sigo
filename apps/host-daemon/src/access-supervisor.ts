import { setTimeout as delay } from "node:timers/promises";

import type { TrustedDevice } from "@sigo/access/contract";

import {
  AccessUnavailable,
  type AccessAuthority,
  type PushRegistrationAuthority,
} from "./access-authority.ts";
import { AccessSessionWatches } from "./access-session-watches.ts";
import { createAccessWorkerClient } from "./access-worker-commands.ts";
import {
  accessWorkerEventSchema,
  type AccessWorkerActivation,
  type AccessWorkerEvent,
} from "./access-worker.ts";
import { prepareWorker, type WorkerProcess } from "./worker-process.ts";
import type { WorkerConfig } from "./worker-transport.ts";

interface AccessSupervisorOptions {
  readonly executable: string;
  readonly config: WorkerConfig;
  readonly activation: AccessWorkerActivation;
  readonly signal: AbortSignal;
  readonly log: (message: string) => void;
  readonly onEvent: (event: AccessWorkerEvent) => void;
  readonly onUnavailable: () => void;
}

export interface PreparedAccess {
  activate(): Promise<void>;
  assertReady(): void;
  publish(): void;
  rollback(): Promise<void>;
  retire(): Promise<void>;
}

export interface AccessSupervisor extends PushRegistrationAuthority {
  readonly access: AccessAuthority;
  start(): Promise<void>;
  prepareUpgrade(executable: string): Promise<PreparedAccess>;
  stop(): Promise<void>;
}

export function createAccessSupervisor(options: AccessSupervisorOptions): AccessSupervisor {
  const closing = new AbortController();
  const lifetime = AbortSignal.any([closing.signal, options.signal]);
  const sessions = new AccessSessionWatches(options.config.stateDirectory);
  let active: WorkerProcess | undefined;
  let transferring: WorkerProcess | undefined;
  let replacement: Promise<void> | undefined;
  const rpc = createAccessWorkerClient(() => active);

  async function prepare(executable: string): Promise<WorkerProcess> {
    let candidate: WorkerProcess | undefined;
    const prepared = await prepareWorker({
      executable,
      role: "access",
      config: options.config,
      signal: lifetime,
      onMessage(value) {
        if (!candidate || active !== candidate || candidate.signal.aborted || lifetime.aborted)
          return;
        const event = accessWorkerEventSchema.safeParse(value);
        if (event.success) options.onEvent(event.data);
      },
    });
    candidate = prepared;
    void prepared.exited.then((reason) => {
      if (active !== prepared || transferring === prepared || lifetime.aborted) return;
      active = undefined;
      options.onUnavailable();
      options.log(`Access worker exited (${reason}); restarting.`);
      scheduleRestart(prepared);
    });
    return prepared;
  }

  function publish(candidate: WorkerProcess): void {
    active = candidate;
    transferring = undefined;
    options.log(`Access worker active (pid ${candidate.pid}).`);
    options.onEvent({ type: "push_changed" });
  }

  async function start(executable: string): Promise<void> {
    const candidate = await prepare(executable);
    try {
      await candidate.activate(options.activation);
      lifetime.throwIfAborted();
      candidate.signal.throwIfAborted();
      publish(candidate);
    } catch (error) {
      await candidate.stop();
      throw error;
    }
  }

  function scheduleRestart(previous: WorkerProcess): void {
    replacement = restart(previous).catch(() => undefined);
  }

  async function restart(previous: WorkerProcess): Promise<void> {
    await previous.stop();
    while (!lifetime.aborted) {
      await delay(100, undefined, { signal: lifetime });
      try {
        await start(previous.executable);
        return;
      } catch {
        if (!lifetime.aborted) options.log("Access worker restart failed; retrying.");
        await delay(750, undefined, { signal: lifetime });
      }
    }
  }

  async function prepareUpgrade(executable: string): Promise<PreparedAccess> {
    const previous = active;
    if (!previous) throw new AccessUnavailable();
    const candidate = await prepare(executable);
    if (!candidate.health.storage || candidate.health.storage !== previous.health.storage) {
      await candidate.stop();
      throw new Error("The Access schema changed and requires a new installed service executable.");
    }
    return {
      async activate() {
        if (active !== previous || previous.signal.aborted) throw new AccessUnavailable();
        transferring = previous;
        await previous.quiesce();
        active = undefined;
        await candidate.activate(options.activation);
      },
      assertReady() {
        lifetime.throwIfAborted();
        candidate.signal.throwIfAborted();
      },
      publish: () => publish(candidate),
      async rollback() {
        await candidate.stop().catch((error: unknown) => {
          if (!candidate.signal.aborted) throw error;
          options.log(`Access candidate cleanup failed: ${String(error)}`);
        });
        if (transferring !== previous) return;
        if (lifetime.aborted) {
          await previous.stop();
          transferring = undefined;
          return;
        }
        try {
          await previous.activate(options.activation);
          previous.signal.throwIfAborted();
          publish(previous);
        } catch {
          active = undefined;
          transferring = undefined;
          options.onUnavailable();
          options.log("Access worker could not reactivate after rollback; restarting.");
          scheduleRestart(previous);
        }
      },
      retire: () => previous.stop(),
    };
  }

  function withOnline<T extends { devices: TrustedDevice[] }>(state: T): T {
    const online = sessions.onlineDevices();
    return {
      ...state,
      devices: state.devices.map((device) => ({ ...device, online: online.has(device.id) })),
    };
  }

  return {
    access: {
      ...rpc,
      hasSession: (session) => sessions.hasSession(session),
      mayControlTerminals: (session) => sessions.hasSession(session),
      sessionDeviceName: (session) => sessions.deviceName(session),
      trustedDeviceIds: () => sessions.trustedDeviceIds(),
      watchAccessSession: (session, connection) => sessions.watch(session, connection),
      channelDeviceTrust(device) {
        if (!active || active.signal.aborted) return "reject";
        return sessions.channelDeviceTrust(device);
      },
      channelDeviceName(device) {
        if (!active || active.signal.aborted) return undefined;
        return sessions.channelDeviceName(device);
      },
      async trustedDevices(session, proof) {
        const state = await rpc.trustedDevices(session, proof);
        return state && sessions.hasSession(session) ? withOnline(state) : undefined;
      },
      async channelTrustedDevices(device) {
        const state = await rpc.channelTrustedDevices(device);
        return state && sessions.channelDeviceName(device) !== undefined
          ? withOnline(state)
          : undefined;
      },
      async ownerDevices() {
        return withOnline(await rpc.ownerDevices());
      },
      async runOwnerDeviceCommand(command) {
        const reply = await rpc.runOwnerDeviceCommand(command);
        if (command.action === "revoke" && reply.kind === "applied")
          sessions.revoke(command.deviceId);
        return reply.kind === "devices" ? { ...reply, state: withOnline(reply.state) } : reply;
      },
      async revokeKnownLocalDevice(device) {
        const revoked = await rpc.revokeKnownLocalDevice(device);
        if (revoked) sessions.revoke(device);
        return revoked;
      },
      async revokeDevice(session, proof, device) {
        const revoked = await rpc.revokeDevice(session, proof, device);
        if (revoked === "revoked") sessions.revoke(device);
        return revoked;
      },
      async revokeChannelDevice(actingDevice, device) {
        const revoked = await rpc.revokeChannelDevice(actingDevice, device);
        if (revoked === "revoked") sessions.revoke(device);
        return revoked;
      },
      async disconnect(session) {
        await rpc.disconnect(session);
        sessions.disconnect(session);
      },
    },
    registerPush: (session, proof, registration) => rpc.registerPush(session, proof, registration),
    registerChannelPush: (device, registration) => rpc.registerChannelPush(device, registration),
    start: () => start(options.executable),
    prepareUpgrade,
    async stop() {
      closing.abort();
      await replacement;
      await active?.stop();
      sessions.close();
    },
  };
}
