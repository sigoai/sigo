import {
  callSessionDocument,
  CoreProtocolError,
  type CoreRpcSession,
  type CoreRunRequest,
  execSessionProgram,
  interruptSession,
  killSessionTerminal,
  labelSessionTerminal,
  openActiveCore,
  type OpenActiveCoreOptions,
  type CoreObserveEvent,
  type ObserveCoreOptions,
  observeCore,
  openCoreFileTransfer,
  readSessionScreen,
  readSessionTerminal,
  runSessionTerminal,
  sendSessionInput,
} from "@sigo/hc-rpc";
import { z } from "zod";

import { coreDisplayName, type LocalCoreStatus } from "../contract.ts";
import {
  attachOptions,
  readFreshDirectory,
  withCoreSession,
  type AcquireStreamSession,
} from "./core-session-transport.ts";
import type {
  CoreGrid,
  CoreObservationRoute,
  CoreObserveOptions,
  CoreSession,
} from "./core-session-types.ts";

// Core file RPC requests stay under 64 KiB once encoded, so files go in 32 KiB slices (as terminal image paste).
const FILE_SLICE_BYTES = 32 * 1024;
const liveTerminalSchema = z.object({
  pid: z.number().int().positive(),
  created_ms: z.number().int().nonnegative(),
});

export function observeWithStreamPool(
  path: string,
  hostCoreId: string,
  targetAddress: string,
  signal: AbortSignal,
  acquireStreamSession: AcquireStreamSession | undefined,
  baseOptions: Omit<ObserveCoreOptions, "streamSession">,
): AsyncGenerator<CoreObserveEvent> {
  if (!acquireStreamSession) {
    return observeCore(path, hostCoreId, targetAddress, signal, baseOptions);
  }
  return (async function* () {
    const streamSession = await acquireStreamSession(path, hostCoreId, signal);
    yield* observeCore(path, hostCoreId, targetAddress, signal, {
      ...baseOptions,
      ...(streamSession && { streamSession }),
    });
  })();
}

export async function openActiveWithStreamPool(
  path: string,
  hostCoreId: string,
  targetAddress: string,
  grid: CoreGrid,
  signal: AbortSignal,
  acquireStreamSession: AcquireStreamSession | undefined,
  baseOptions: Omit<OpenActiveCoreOptions, "streamSession">,
): ReturnType<typeof openActiveCore> {
  const streamSession = acquireStreamSession
    ? await acquireStreamSession(path, hostCoreId, signal)
    : undefined;
  return openActiveCore(path, hostCoreId, targetAddress, grid, signal, {
    ...baseOptions,
    ...(streamSession && { streamSession }),
  });
}

export function localSession(
  path: string,
  coreId: string,
  coreName: string | null,
  directory: unknown,
  rpcSession?: CoreRpcSession,
  status?: LocalCoreStatus,
  acquireStreamSession?: AcquireStreamSession,
): CoreSession {
  return {
    coreId,
    socketPath: path,
    ...(coreName && { coreName }),
    name: coreDisplayName(path),
    ...(status && { status }),
    directory,
    async readDirectory(signal, options) {
      const { terminals } = await readFreshDirectory(path, coreId, rpcSession, signal, options);
      return terminals.filter(({ address }) => !address.includes("/"));
    },
    documents: (signal: AbortSignal) => ({
      async read(name: string) {
        const reply = await withCoreSession(path, coreId, rpcSession, signal, (session) =>
          callSessionDocument(session, "doc.get", { name }, signal),
        );
        if (reply.kind !== "result") throw new CoreProtocolError("Invalid document read reply.");
        return reply.value;
      },
      write(name: string, version: number, value: object) {
        return withCoreSession(path, coreId, rpcSession, signal, (session) =>
          callSessionDocument(session, "doc.set", { name, version, value }, signal),
        );
      },
    }),
    observe: (
      address: string,
      signal: AbortSignal,
      onRoute?: (route: CoreObservationRoute) => void,
      options?: CoreObserveOptions,
    ) =>
      observeWithStreamPool(path, coreId, address, signal, acquireStreamSession, {
        ...(rpcSession && { session: rpcSession }),
        ...attachOptions(options, onRoute, { socket: path, coreId, address }),
      }),
    terminal(address: string, signal: AbortSignal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        readSessionTerminal(session, address, signal),
      );
    },
    exec(request, signal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        execSessionProgram(session, request, signal),
      );
    },
    run(request: CoreRunRequest, signal: AbortSignal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        runSessionTerminal(session, request, signal),
      );
    },
    kill(address: string, signal: AbortSignal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        killSessionTerminal(session, address, signal),
      );
    },
    label(address: string, labels: Readonly<Record<string, string>>, signal: AbortSignal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        labelSessionTerminal(session, address, labels, signal),
      );
    },
    screen(address: string, signal: AbortSignal, lines?: number) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        readSessionScreen(session, address, signal, lines),
      );
    },
    openActive: (address, grid, signal, onRoute, options) =>
      openActiveWithStreamPool(
        path,
        coreId,
        address,
        grid,
        signal,
        acquireStreamSession,
        attachOptions(options, onRoute, { socket: path, coreId, address }),
      ),
    input(address, input, signal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        sendSessionInput(session, address, input, signal),
      );
    },
    interrupt(address, signal) {
      return withCoreSession(path, coreId, rpcSession, signal, (session) =>
        interruptSession(session, address, signal),
      );
    },
    async putFile(address, name, bytes, signal) {
      const facts = await withCoreSession(path, coreId, rpcSession, signal, (session) =>
        readSessionTerminal(session, address, signal),
      );
      const live = liveTerminalSchema.safeParse(facts);
      if (!live.success) return undefined;
      // The transfer checks the terminal is still this instance before it writes anything.
      const instance = { pid: live.data.pid, createdMs: live.data.created_ms };
      const file = await openCoreFileTransfer(
        path,
        coreId,
        address,
        name,
        bytes.length,
        instance,
        signal,
      );
      try {
        for (let offset = 0; offset < bytes.length; offset += FILE_SLICE_BYTES)
          await file.chunk(offset, bytes.subarray(offset, offset + FILE_SLICE_BYTES));
        return await file.finish();
      } finally {
        file.close();
      }
    },
  };
}
