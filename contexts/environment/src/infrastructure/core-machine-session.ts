import {
  callSessionDocument,
  CoreIdentityChangedError,
  CoreProtocolError,
  type CoreRpcSession,
  type CoreRunRequest,
  execSessionProgram,
  killSessionTerminal,
  labelSessionTerminal,
  readSessionFile,
  readSessionScreen,
  readSessionTerminal,
  runSessionTerminal,
  sendSessionInput,
} from "@sigo/hc-rpc";
import type { z } from "zod";

import { coreMachineSchema, type LocalCoreStatus, type MachineTargetStatus } from "../contract.ts";
import { observeWithStreamPool, openActiveWithStreamPool } from "./core-local-session.ts";
import {
  attachOptions,
  readFreshDirectory,
  withCoreSession,
  type AcquireStreamSession,
} from "./core-session-transport.ts";
import type {
  CoreMachineTarget,
  CoreObservationRoute,
  CoreObserveOptions,
  CoreSession,
} from "./core-session-types.ts";

/**
 * Session for a remote machine: adds the `machine/` prefix to all terminal addresses in this layer before forwarding to core,
 * and strips it again on directory reads and events. Document reads/writes carry `on`; machine target document push is driven by
 * shared event-source invalidation supplemented with low-frequency rechecks for external writes.
 */
export function machineSession(
  path: string,
  localCoreId: string,
  machine: z.infer<typeof coreMachineSchema>,
  terminals: readonly unknown[],
  rpcSession?: CoreRpcSession,
  status?: LocalCoreStatus,
  machineStatus?: MachineTargetStatus,
  acquireStreamSession?: AcquireStreamSession,
): CoreSession {
  const prefix = `${machine.name}/`;
  const address = (terminal: string) => `${prefix}${terminal}`;
  const machineRoute = (terminal: string) => ({
    socket: path,
    coreId: machine.id,
    address: terminal,
    machine: { hostCoreId: localCoreId, name: machine.name },
  });
  const identityMismatch =
    machineStatus?.state === "identity_mismatch" || machine.state === "identity_mismatch";
  const assertIdentity = () => {
    if (!identityMismatch) return;
    throw new CoreIdentityChangedError({
      expectedCoreId: machineStatus?.expectedId ?? machine.id,
      ...(machineStatus?.actualId && { actualCoreId: machineStatus.actualId }),
    });
  };
  const exec: CoreMachineTarget["exec"] = async (request, signal) => {
    assertIdentity();
    return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
      execSessionProgram(session, { ...request, on: machine.name }, signal),
    );
  };
  return {
    coreId: machine.id,
    name: machine.name,
    ...(status && { status }),
    machine: {
      ...machine,
      ...(identityMismatch && { state: "identity_mismatch" }),
      sourceCoreId: localCoreId,
      ...(machineStatus && { targetStatus: machineStatus }),
      exec,
      async readFile(request, signal) {
        assertIdentity();
        return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
          readSessionFile(session, { ...request, on: machine.name }, signal),
        );
      },
    },
    directory: { terminals },
    async readDirectory(signal, options) {
      assertIdentity();
      const fresh = await readFreshDirectory(path, localCoreId, rpcSession, signal, options);
      if (
        !fresh.machines?.some(
          ({ name, id, state }) =>
            name === machine.name && id === machine.id && state === "connected",
        )
      )
        throw new CoreProtocolError("Machine directory is unavailable.");
      return fresh.terminals
        .filter(({ address }) => address.startsWith(prefix))
        .map((terminal) => {
          terminal.address = terminal.address.slice(prefix.length);
          return terminal;
        });
    },
    exec,
    documents: (signal: AbortSignal) => ({
      async read(name: string) {
        assertIdentity();
        const reply = await withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
          callSessionDocument(session, "doc.get", { name, on: machine.name }, signal),
        );
        if (reply.kind !== "result") throw new CoreProtocolError("Invalid document read reply.");
        return reply.value;
      },
      async write(name: string, version: number, value: object) {
        assertIdentity();
        return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
          callSessionDocument(
            session,
            "doc.set",
            { name, version, value, on: machine.name },
            signal,
          ),
        );
      },
    }),
    observe: (
      terminal: string,
      signal: AbortSignal,
      onRoute?: (route: CoreObservationRoute) => void,
      options?: CoreObserveOptions,
    ) => {
      assertIdentity();
      return observeWithStreamPool(
        path,
        localCoreId,
        address(terminal),
        signal,
        acquireStreamSession,
        {
          ...(rpcSession && { session: rpcSession }),
          ...attachOptions(options, onRoute, machineRoute(terminal)),
        },
      );
    },
    async terminal(terminal: string, signal: AbortSignal) {
      assertIdentity();
      return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        readSessionTerminal(session, address(terminal), signal),
      );
    },
    async run(request: CoreRunRequest, signal: AbortSignal) {
      assertIdentity();
      const opened = await withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        runSessionTerminal(session, { ...request, on: machine.name }, signal),
      );
      if (!opened.startsWith(prefix))
        throw new CoreProtocolError("Machine terminal address is unexpected.");
      return opened.slice(prefix.length);
    },
    async kill(terminal: string, signal: AbortSignal) {
      assertIdentity();
      return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        killSessionTerminal(session, address(terminal), signal),
      );
    },
    async label(terminal: string, labels: Readonly<Record<string, string>>, signal: AbortSignal) {
      assertIdentity();
      return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        labelSessionTerminal(session, address(terminal), labels, signal),
      );
    },
    async screen(terminal: string, signal: AbortSignal, lines?: number) {
      assertIdentity();
      return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        readSessionScreen(session, address(terminal), signal, lines),
      );
    },
    openActive: (terminal, grid, signal, onRoute, options) => {
      assertIdentity();
      return openActiveWithStreamPool(
        path,
        localCoreId,
        address(terminal),
        grid,
        signal,
        acquireStreamSession,
        attachOptions(options, onRoute, machineRoute(terminal)),
      );
    },
    async input(terminal, input, signal) {
      assertIdentity();
      return withCoreSession(path, localCoreId, rpcSession, signal, (session) =>
        sendSessionInput(session, address(terminal), input, signal),
      );
    },
  };
}
