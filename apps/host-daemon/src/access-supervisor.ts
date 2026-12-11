import { setTimeout as delay } from "node:timers/promises";

import type { TrustedDevice } from "@sigo/access/contract";

import type { AccessAuthority, PushRegistrationAuthority } from "./access-authority.ts";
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
  readonly log: (message: string) => void;
  readonly onEvent: (event: AccessWorkerEvent) => void;
  readonly onUnavailable: () => void;
}

export interface AccessSupervisor extends PushRegistrationAuthority {
  readonly access: AccessAuthority;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export function createAccessSupervisor(options: AccessSupervisorOptions): AccessSupervisor {
  const lifetime = new AbortController();
  const sessions = new AccessSessionWatches(options.config.stateDirectory);
  let active: WorkerProcess | undefined;
  let replacement: Promise<void> | undefined;
  const rpc = createAccessWorkerClient(() => active);

  async function start(): Promise<void> {
    let candidate: WorkerProcess;
    candidate = await prepareWorker({
      executable: options.executable,
      role: "access",
      config: options.config,
      signal: lifetime.signal,
      onMessage(value) {
        if (active !== candidate || candidate.signal.aborted || lifetime.signal.aborted) return;
        const event = accessWorkerEventSchema.safeParse(value);
        if (event.success) options.onEvent(event.data);
      },
    });
    try {
      await candidate.activate(options.activation);
      lifetime.signal.throwIfAborted();
      candidate.signal.throwIfAborted();
      active = candidate;
      options.log(`Access worker active (pid ${candidate.pid}).`);
      options.onEvent({ type: "push_changed" });
    } catch (error) {
      await candidate.stop();
      throw error;
    }
    void candidate.exited.then((reason) => {
      if (active !== candidate || lifetime.signal.aborted) return;
      active = undefined;
      options.onUnavailable();
      options.log(`Access worker exited (${reason}); restarting.`);
      replacement = restart(candidate).catch(() => undefined);
    });
  }

  async function restart(previous: WorkerProcess): Promise<void> {
    await previous.stop();
    while (!lifetime.signal.aborted) {
      await delay(100, undefined, { signal: lifetime.signal });
      try {
        await start();
        return;
      } catch {
        if (!lifetime.signal.aborted) options.log("Access worker restart failed; retrying.");
        await delay(750, undefined, { signal: lifetime.signal });
      }
    }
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
      async trustedDevices(session, proof) {
        const state = await rpc.trustedDevices(session, proof);
        return state && sessions.hasSession(session) ? withOnline(state) : undefined;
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
      async disconnect(session) {
        await rpc.disconnect(session);
        sessions.disconnect(session);
      },
    },
    registerPush: (session, proof, registration) => rpc.registerPush(session, proof, registration),
    start,
    async stop() {
      lifetime.abort();
      await replacement;
      await active?.stop();
      sessions.close();
    },
  };
}
