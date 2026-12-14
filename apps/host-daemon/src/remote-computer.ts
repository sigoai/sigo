import { AccountApi, AccountSessionExpired, GrantRefused } from "@sigo/accounts/client";
import type { EnvironmentHello } from "@sigo/environment/contract";
import { loadAccountLink } from "@sigo/environment/server";

import { CLI_WORKBENCH_FEATURE } from "./cli-workbench-contract.ts";
import {
  REMOTE_RUNTIME_UPDATE_FEATURE,
  type RemoteComputerCommand,
  type RemoteComputerRejection,
  type RemoteComputerResult,
  type RemoteComputerRouting,
} from "./remote-computer-contract.ts";
import {
  connectRemoteComputer,
  RemoteComputerFailure,
  type RemoteComputerPeer,
  type ComputerIdentity,
} from "./remote-computer-peer.ts";

const MAX_PEERS = 32;

interface RemoteComputersOptions {
  stateDirectory: string;
  environmentId: string;
  identity: ComputerIdentity;
  allowWrites: boolean;
  shutdown: AbortSignal;
}

interface LinkIdentity {
  id: string;
  generation: string;
}

interface ReadyComputer {
  kind: "ready";
  peer: RemoteComputerPeer;
  status: EnvironmentHello;
  source: LinkIdentity;
  target: LinkIdentity;
}

interface RemoteComputers {
  (command: RemoteComputerCommand, signal?: AbortSignal): Promise<RemoteComputerResult>;
  withPeer<T>(
    command: RemoteComputerRouting,
    signal: AbortSignal,
    use: (ready: ReadyComputer) => T | Promise<T>,
    write?: boolean,
  ): Promise<T | RemoteComputerRejection>;
}

export function createRemoteComputers(options: RemoteComputersOptions): RemoteComputers {
  const running = new Map<string, Promise<unknown>>();
  const peers = new Map<string, RemoteComputerPeer>();

  async function prepare(
    command: RemoteComputerRouting,
    lifetime: AbortSignal,
    write: boolean,
  ): Promise<ReadyComputer | RemoteComputerRejection> {
    const { stateDirectory, environmentId, identity } = options;
    const link = loadAccountLink(stateDirectory);
    if (
      !link ||
      link.unlinkedAt ||
      link.service !== command.service ||
      command.id === environmentId
    )
      return { kind: "error", code: "account_mismatch" };
    if (write && !options.allowWrites) return { kind: "error", code: "remote_write_disabled" };
    const signal = AbortSignal.any([lifetime, AbortSignal.timeout(14_000)]);
    const account = new AccountApi(new URL(link.service), {
      bearer: () => command.bearer,
      redirect: "error",
    });
    const accountSession = await account.readSession(signal);
    if (!accountSession) return { kind: "error", code: "sign_in_required" };
    if (accountSession.user.id !== link.accountId)
      return { kind: "error", code: "account_mismatch" };
    const [{ environments }, relay, credential] = await Promise.all([
      account.readEnvironments(signal),
      account.readRelay(signal),
      account.readAccountToken(signal),
    ]);
    const source = environments.find(({ id }) => id === environmentId);
    const target = environments.find(({ id }) => id === command.id);
    if (
      !source?.generation ||
      source.publicKey !== identity.publicKey ||
      target?.generation !== command.generation
    )
      return { kind: "error", code: "link_changed" };
    // The directory is advisory. Relay admission reports offline or a known incompatible registration.

    const assertCurrent = () => {
      options.shutdown.throwIfAborted();
      const current = loadAccountLink(stateDirectory);
      if (
        !current ||
        current.unlinkedAt ||
        current.service !== link.service ||
        current.accountId !== link.accountId ||
        current.linkedAt.getTime() !== link.linkedAt.getTime()
      )
        throw new RemoteComputerFailure("link_changed");
    };
    const scope = JSON.stringify([
      link.service,
      link.accountId,
      link.linkedAt.getTime(),
      source.generation,
      target.id,
      target.generation,
      target.publicKey,
    ]);
    let peer = peers.get(scope);
    if (!peer) {
      if (peers.size >= MAX_PEERS) return { kind: "error", code: "failed" };
      const name = source.name
        .replace(/[\p{Cc}\p{Cf}]/gu, " ")
        .trim()
        .slice(0, 64);
      const connected = await connectRemoteComputer(
        {
          relay,
          credential,
          environmentId: target.id,
          pin: target.publicKey,
          ...(target.channelKeyCertificate && { certificate: target.channelKeyCertificate }),
          identity,
          signal,
          shutdown: options.shutdown,
          assertCurrent,
        },
        account,
        name || "Computer",
      );
      peer = connected;
      peers.set(scope, connected);
      void connected.closed.then(() => {
        if (peers.get(scope) === connected) peers.delete(scope);
      });
    }

    const pending = await peer.pending(signal);
    if (pending) return { kind: "pending", ...pending };
    const status = await peer.status(signal);
    return {
      kind: "ready",
      peer,
      status,
      source: { id: source.id, generation: source.generation },
      target: { id: target.id, generation: target.generation },
    };
  }

  async function withPeer<T>(
    command: RemoteComputerRouting,
    signal: AbortSignal,
    use: (ready: ReadyComputer) => T | Promise<T>,
    write = false,
  ): Promise<T | RemoteComputerRejection> {
    // A target can hold one enrollment request for this Environment key. Serialize enrollment and writes.
    // Stream callers return a lazy iterator from use so a watch never blocks writes or renewal.
    const key = JSON.stringify([command.service, command.id]);
    const previous = running.get(key);
    const lifetime = AbortSignal.any([options.shutdown, signal]);
    const next = (async (): Promise<T | RemoteComputerRejection> => {
      await previous;
      try {
        lifetime.throwIfAborted();
        const ready = await prepare(command, lifetime, write);
        return ready.kind === "ready" ? await use(ready) : ready;
      } catch (error: unknown) {
        if (error instanceof RemoteComputerFailure) return { kind: "error", code: error.code };
        if (error instanceof AccountSessionExpired)
          return { kind: "error", code: "sign_in_required" };
        if (error instanceof GrantRefused) return { kind: "error", code: "link_changed" };
        return { kind: "error", code: "failed" };
      }
    })();
    running.set(key, next);
    try {
      return await next;
    } finally {
      if (running.get(key) === next) running.delete(key);
    }
  }

  function execute(
    command: RemoteComputerCommand,
    signal: AbortSignal = options.shutdown,
  ): Promise<RemoteComputerResult> {
    if (command.action === "rename" || command.action === "unlink")
      return Promise.resolve({ kind: "error", code: "failed" });
    return withPeer<RemoteComputerResult>(
      command,
      signal,
      async ({ status, peer, source, target }) => {
        const active = AbortSignal.any([signal, options.shutdown]);
        if (command.action === "devices")
          return { kind: "devices", state: await peer.devices(active) };
        if (command.action === "connect") return { kind: "connected", version: status.appVersion };
        if (command.action === "workbench") {
          if (!status.features.includes(CLI_WORKBENCH_FEATURE))
            return { kind: "error", code: "update_daemon" };
          return { kind: "workbench", data: await peer.workbench(command.operation, active) };
        }
        if (!status.features.includes(REMOTE_RUNTIME_UPDATE_FEATURE))
          return { kind: "error", code: "update_unavailable" };
        await peer.update(target.generation, source, active);
        return { kind: "update_started" };
      },
      command.action === "update",
    );
  }

  return Object.assign(execute, { withPeer });
}
