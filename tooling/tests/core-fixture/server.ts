// Protocol-fixture JSON-RPC server that mimics the core wire protocol for acceptance tests.
import { once } from "node:events";
import { createServer } from "node:net";

import { expect } from "@playwright/test";

import {
  broadcastTerminalEvent,
  docMatches,
  fixtureFrame,
  formatMachines,
  locate,
  machineTerminal,
  paintViewer,
  resizeViewers,
  sendEventNotification,
  snapshotTerminals,
  terminalAgentFacts,
  type FixtureState,
} from "./state.ts";
import type { FixtureMachine, FixtureTerminal, FixtureViewer, ProbeReading } from "./types.ts";

export async function startProtocolFixture(state: FixtureState, socketPath: string) {
  const fixture = createServer((socket) => {
    state.sockets.add(socket);
    const socketViewers = new Map<number, FixtureViewer>();
    // Clients (e.g. Host daemon after a relay tunnel closes) may disconnect before a reply; write failure is not a fixture error.
    socket.on("error", () => socket.destroy());
    socket.once("close", () => {
      state.sockets.delete(socket);
      for (const viewer of socketViewers.values()) {
        state.attachedViewers.delete(viewer);
      }
      socketViewers.clear();
      state.docSubscribers.delete(socket);
      state.terminalSubscribers.delete(socket);
    });
    let framed = false;
    let nextChannel = 1;
    const observeChannels = new Set<number>();
    const activeChannels = new Set<number>();
    const channelAddress = new Map<number, string>();
    const activeCloses = new Map<number, () => void>();
    let pending = Buffer.alloc(0);
    socket.on("data", async (chunk) => {
      if (typeof chunk === "string") {
        socket.destroy(new TypeError("core 协议夹具只接收字节流。"));
        return;
      }
      pending = Buffer.concat([pending, chunk]);
      while (pending.length) {
        const newline = framed ? -1 : pending.indexOf(10);
        if (framed && pending.length < 9) return;
        const length = framed ? pending.readUInt32LE(5) : newline;
        if (length < 0 || pending.length < length + (framed ? 9 : 1)) return;
        const payload = pending.subarray(framed ? 9 : 0, framed ? 9 + length : length);
        const channel = framed ? pending.readUInt32LE() : 0;
        const kind = framed ? pending[4] : 0;
        pending = pending.subarray(length + (framed ? 9 : 1));
        if (channel !== 0) {
          if (activeChannels.has(channel) && kind === 0) {
            const text = payload.toString();
            state.keys += text;
            const addr = channelAddress.get(channel);
            if (addr) state.targetKeys.set(addr, (state.targetKeys.get(addr) ?? "") + text);
            for (const viewer of state.attachedViewers) paintViewer(state, viewer);
          } else if (activeChannels.has(channel) && kind === 3) {
            const addr = channelAddress.get(channel);
            if (addr) {
              resizeViewers(state, addr, {
                cols: payload.readUInt16LE(),
                rows: payload.readUInt16LE(2),
              });
            }
          } else if (kind === 2) {
            // Client closed a channel (release takeover, close observe stream, unsubscribe).
            const wasActive = activeChannels.delete(channel);
            const wasObserve = observeChannels.delete(channel);
            const existingViewer = socketViewers.get(channel);
            if (existingViewer) {
              socketViewers.delete(channel);
              state.attachedViewers.delete(existingViewer);
            }
            channelAddress.delete(channel);
            activeCloses.get(channel)?.();
            activeCloses.delete(channel);
            if ((wasActive || wasObserve) && !socket.destroyed) {
              socket.write(fixtureFrame(channel, 2, Buffer.alloc(0)));
            }
            const termSub = state.terminalSubscribers.get(socket);
            if (termSub?.channel === channel) {
              state.terminalSubscribers.delete(socket);
              socket.write(fixtureFrame(channel, 2, Buffer.alloc(0)));
            }
            const docSub = state.docSubscribers.get(socket);
            if (docSub?.channel === channel) {
              state.docSubscribers.delete(socket);
              socket.write(fixtureFrame(channel, 2, Buffer.alloc(0)));
            }
          } else if (activeChannels.has(channel)) {
            // Credit, focus, display facts (FACTS, SIGO-193 cell pixels), and auto-responses on the takeover channel: ignored by fixture.
            expect([1, 4, 5, 6]).toContain(kind);
          } else if (observeChannels.has(channel)) {
            expect(kind).toBe(1);
          }
          continue;
        }
        const { id, method, params } = JSON.parse(payload.toString());
        const reply = (result: object) => {
          const json = JSON.stringify({ jsonrpc: "2.0", id, result });
          socket.write(framed ? fixtureFrame(0, 0, Buffer.from(json)) : json + "\n");
        };
        // When a machine target is unreachable, reply `unavailable` like core: attach/get/label cannot proceed and the client shows disconnected.
        const fail = (kind: string) => {
          const json = JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32000, data: { kind } },
          });
          socket.write(framed ? fixtureFrame(0, 0, Buffer.from(json)) : json + "\n");
        };
        if (method === "hello") {
          reply({
            core: { id: state.name },
            generation: 1,
            framed: params.framed === true,
            version: "0.0.0-fixture",
          });
          framed = params.framed === true;
        } else if (method === "terminal.list") {
          const listed = (terminal: FixtureTerminal, remote: FixtureMachine | undefined) => ({
            address: remote ? `${remote.name}/${terminal.address}` : terminal.address,
            name: terminal.name,
            state: terminal.state,
            argv: terminal.argv ?? [],
            cwd: terminal.cwd ?? "",
            cols: terminal.cols ?? state.size.cols,
            rows: terminal.rows ?? state.size.rows,
            created_ms:
              (!remote ? state.agentFacts.get(terminal.address)?.created_ms : undefined) ?? 0,
            screen: "exact",
            ...(terminal.title ? { title: terminal.title } : {}),
            ...(terminal.labels ? { labels: terminal.labels } : {}),
            ...(terminal.state === "finished" && {
              exit_code: terminal.exitCode ?? 0,
              ...(terminal.finishedAt != null && { finished_ms: terminal.finishedAt }),
            }),
            ...(!remote
              ? {
                  // Match real herdr-core's positive `pid` on live local terminals without matching any real OS process.
                  ...(terminal.state === "live" ? { pid: 999_999 } : {}),
                  ...terminalAgentFacts(state, terminal),
                }
              : {}),
          });
          reply({
            terminals: [
              ...state.terminals
                .filter(
                  ({ state: terminalState }) => params.all === true || terminalState === "live",
                )
                .map((terminal) => listed(terminal, undefined)),
              ...state.machineState.flatMap((machine) =>
                machine.state === "connected"
                  ? machine.terminals
                      .filter(
                        ({ state: terminalState }) =>
                          params.all === true || terminalState === "live",
                      )
                      .map((terminal) => listed(terminal, machine))
                  : [],
              ),
            ],
            machines: formatMachines(state),
          });
        } else if (method === "machine.list") {
          reply({ machines: formatMachines(state) });
        } else if (method === "terminal.run") {
          if (state.failures > 0) {
            state.failures -= 1;
            fail("spawn_failed");
            continue;
          }
          const targetMachine =
            typeof params.on === "string"
              ? state.machineState.find(({ name: label }) => label === params.on)
              : undefined;
          if (
            typeof params.on === "string" &&
            (!targetMachine || targetMachine.state !== "connected")
          ) {
            fail("unavailable");
            continue;
          }
          const terminal: FixtureTerminal = {
            address: targetMachine ? `t${state.nextMachineAddress++}` : `t${state.nextAddress++}`,
            name: params.name ?? null,
            state: "live",
            argv: params.argv,
            cwd: params.cwd,
            labels: params.labels,
          };
          (targetMachine?.terminals ?? state.terminals).push(terminal);
          if (!targetMachine) state.runs.push(terminal);
          const fullAddress = targetMachine
            ? `${targetMachine.name}/${terminal.address}`
            : terminal.address;
          if (state.lostReceipts > 0) {
            state.lostReceipts -= 1;
            socket.destroy();
          } else {
            reply({ address: fullAddress });
          }
          broadcastTerminalEvent(state, "created", fullAddress, {
            address: fullAddress,
            name: terminal.name,
            state: terminal.state,
            ...(terminal.cwd ? { cwd: terminal.cwd } : {}),
            ...(terminal.title ? { title: terminal.title } : {}),
            labels: terminal.labels ?? {},
          });
        } else if (method === "terminal.kill" || method === "terminal.rm") {
          const located = locate(state, params.terminal);
          const pool = located?.machine ? located.machine.terminals : state.terminals;
          const index = pool.findIndex(
            ({ address }) => address === (located?.local ?? params.terminal),
          );
          const terminal = pool[index];
          if (!terminal) {
            fail("not_found");
            continue;
          }
          const fullAddress = located?.address ?? terminal.address;
          if (method === "terminal.kill") {
            terminal.state = "finished";
            terminal.exitCode = 0;
            terminal.finishedAt = Date.now();
            reply(terminal);
            broadcastTerminalEvent(state, "finished", fullAddress, {
              exit_code: terminal.exitCode,
              finished_ms: terminal.finishedAt,
              reason: "killed",
              signal: "SIGKILL",
            });
          } else {
            pool.splice(index, 1);
            reply({ removed: terminal.address });
            broadcastTerminalEvent(state, "removed", fullAddress, null);
          }
        } else if (method === "terminal.label") {
          // Parked pane clears shared labels (SIGO-197): `key=` removes, others set.
          const located = locate(state, params.terminal);
          if (located?.machine && located.machine.state !== "connected") {
            fail("unavailable");
            continue;
          }
          const terminal = (located?.machine ? located.machine.terminals : state.terminals).find(
            ({ address }) => address === (located?.local ?? params.terminal),
          );
          if (!terminal) {
            fail("not_found");
            continue;
          }
          const labels = { ...terminal.labels };
          for (const [key, value] of Object.entries(params.labels as Record<string, string>)) {
            if (value) labels[key] = value;
            else delete labels[key];
          }
          terminal.labels = labels;
          reply({
            address: terminal.address,
            name: terminal.name,
            state: terminal.state,
            argv: terminal.argv ?? [],
            cwd: terminal.cwd ?? "",
            cols: terminal.cols ?? state.size.cols,
            rows: terminal.rows ?? state.size.rows,
            created_ms:
              (!located?.machine
                ? state.agentFacts.get(terminal.address)?.created_ms
                : undefined) ?? 0,
            screen: "exact",
            labels,
          });
          broadcastTerminalEvent(state, "labels", located?.address ?? terminal.address, { labels });
        } else if (method === "events.subscribe") {
          // Host daemon's shared live projection and Agent projection subscription: supports framed dedicated event channel (channel >= 1) with plain fallback.
          // Document-only subscriptions (SIGO-196) return an empty terminal snapshot per core's rule, then emit a doc event on each doc.set.
          const docs = Array.isArray(params.docs) ? (params.docs as string[]) : [];
          const documentOnly = docs.length > 0;
          const eventChannel = framed ? nextChannel++ : null;
          if (documentOnly)
            state.docSubscribers.set(socket, { framed, channel: eventChannel, docs });
          else state.terminalSubscribers.set(socket, { framed, channel: eventChannel });
          reply({
            channel: eventChannel,
            seq: state.seq,
            terminals: documentOnly ? [] : snapshotTerminals(state),
          });
        } else if (method === "terminal.get") {
          // Facts for a single terminal (rerun reuses argv, cwd, name, and labels of a finished terminal).
          const located = locate(state, params.terminal);
          if (located?.machine && located.machine.state !== "connected") {
            fail("unavailable");
            continue;
          }
          const terminal = (located?.machine ? located.machine.terminals : state.terminals).find(
            ({ address }) => address === (located?.local ?? params.terminal),
          );
          if (!terminal) {
            fail("not_found");
            continue;
          }
          reply({
            address: located?.machine
              ? `${located.machine.name}/${terminal.address}`
              : terminal.address,
            name: terminal.name,
            state: terminal.state,
            argv: terminal.argv ?? ["/bin/sh"],
            cwd: terminal.cwd ?? "",
            cols: terminal.cols ?? state.size.cols,
            rows: terminal.rows ?? state.size.rows,
            created_ms:
              (!located?.machine
                ? state.agentFacts.get(terminal.address)?.created_ms
                : undefined) ?? 0,
            screen: "exact",
            labels: terminal.labels ?? {},
            keep: false,
            ...(!located?.machine ? terminalAgentFacts(state, terminal) : {}),
            ...(terminal.state === "finished" && {
              exit_code: terminal.exitCode ?? 0,
              ...(terminal.finishedAt != null && { finished_ms: terminal.finishedAt }),
            }),
          });
        } else if (method === "machine.exec") {
          const machine =
            typeof params.on === "string"
              ? state.machineState.find(({ name: label }) => label === params.on)
              : undefined;
          if (typeof params.on === "string" && (!machine || machine.state !== "connected")) {
            fail("machine_unknown");
            continue;
          }
          const execParams = {
            ...params,
            ...(typeof params.input === "string" && {
              input: Buffer.from(params.input, "base64"),
            }),
          };
          const result = machine?.exec
            ? await machine.exec(execParams)
            : { code: 1, stdout: "", stderr: "" };
          reply({
            code: result.code,
            stdout: Buffer.isBuffer(result.stdout)
              ? result.stdout.toString("base64")
              : Buffer.from(result.stdout ?? "").toString("base64"),
            stderr: Buffer.isBuffer(result.stderr)
              ? result.stderr.toString("base64")
              : Buffer.from(result.stderr ?? "").toString("base64"),
            timed_out: result.timedOut === true,
            truncated: result.truncated === true,
          });
        } else if (method === "file.read") {
          const machine =
            typeof params.on === "string"
              ? state.machineState.find(({ name: label }) => label === params.on)
              : undefined;
          if (typeof params.on === "string" && (!machine || machine.state !== "connected")) {
            fail("machine_unknown");
            continue;
          }
          if (!machine?.readFile) {
            fail("unavailable");
            continue;
          }
          const readResult = await machine.readFile(params);
          if ("errorKind" in readResult) {
            fail(readResult.errorKind);
            continue;
          }
          reply(readResult);
        } else if (method === "doc.get") {
          expect(params.name).toBe("herdr-app");
          const machine =
            typeof params.on === "string"
              ? state.machineState.find(({ name: label }) => label === params.on)
              : undefined;
          if (typeof params.on === "string" && (!machine || machine.state !== "connected")) {
            fail("unavailable");
            continue;
          }
          reply(machine ? (machine.document ?? { version: 0, value: null }) : state.document);
        } else if (method === "doc.set") {
          expect(params.name).toBe("herdr-app");
          const machine =
            typeof params.on === "string"
              ? state.machineState.find(({ name: label }) => label === params.on)
              : undefined;
          if (typeof params.on === "string" && (!machine || machine.state !== "connected")) {
            fail("unavailable");
            continue;
          }
          if (machine) {
            const current = machine.document ?? { version: 0, value: null };
            if (params.version !== current.version) {
              fail("conflict");
              continue;
            }
            machine.document = { version: current.version + 1, value: params.value };
            reply({ version: machine.document.version });
            continue;
          }
          if (params.version !== state.document.version) {
            fail("conflict");
          } else {
            state.document = { version: state.document.version + 1, value: params.value };
            reply({ version: state.document.version });
            state.seq += 1;
            const docPayload = {
              jsonrpc: "2.0",
              method: "event",
              params: {
                seq: state.seq,
                type: "doc",
                terminal: "",
                data: { name: "herdr-app", version: state.document.version },
              },
            };
            for (const [subscriber, sub] of state.docSubscribers)
              if (sub.docs.some((pattern) => docMatches("herdr-app", pattern)))
                sendEventNotification(subscriber, sub, docPayload);
            for (const [subscriber, sub] of state.terminalSubscribers)
              sendEventNotification(subscriber, sub, docPayload);
          }
        } else if (method === "terminal.keys" || method === "terminal.send") {
          const target = state.terminals.find(({ address }) => address === params.terminal);
          if (!target) {
            fail("not_found");
            continue;
          }
          if (target.state !== "live") {
            fail("finished");
            continue;
          }
          if (method === "terminal.keys") {
            const list: unknown = params.keys;
            if (Array.isArray(list)) {
              for (const item of list) {
                if (typeof item === "string") state.keys += item === "enter" ? "\r" : item;
              }
            }
          } else if (typeof params.text === "string") {
            state.keys += `${params.text}\r`;
          }
          for (const viewer of state.attachedViewers) paintViewer(state, viewer);
          reply({ status: null, turn: 0 });
        } else if (method === "terminal.read") {
          const located = locate(state, params.terminal);
          if (located?.machine && located.machine.state !== "connected") {
            fail("unavailable");
            continue;
          }
          const terminal = (located?.machine ? located.machine.terminals : state.terminals).find(
            ({ address }) => address === (located?.local ?? params.terminal),
          );
          if (!terminal) {
            fail("not_found");
            continue;
          }
          reply({ text: "" });
        } else {
          expect(method).toBe("terminal.attach");
          const attached = locate(state, params.terminal);
          if (attached?.machine && attached.machine.state !== "connected") {
            fail("unavailable");
            continue;
          }
          const machineTerminal = attached?.machine
            ? attached.machine.terminals.find(({ address }) => address === attached.local)
            : undefined;
          // Reply `not_found` like core when terminal does not exist (client skips it; real core never returns a seemingly successful attach).
          if (
            attached?.machine
              ? machineTerminal === undefined
              : !state.terminals.some(({ address }) => address === params.terminal)
          ) {
            fail("not_found");
            continue;
          }
          // When forwarded via a machine, the remote core does not understand resize notifications: reply false, do not send RESIZE, and observers track size themselves.
          const remote = Boolean(attached?.machine);
          const notifications = remote ? false : params.observe;
          // Only observe channels negotiate resize notifications; active channels (SIGO-180) omit this field, equivalent to false.
          expect(remote || (params.resize_notifications ?? false) === notifications).toBe(true);
          const channel = nextChannel++;
          if (!params.observe && state.delayActiveAttach) {
            let notifyClose = () => {};
            const closed = new Promise<void>((resolve) => {
              notifyClose = resolve;
            });
            const delay = state.delayActiveAttach(params.terminal, closed);
            if (delay) {
              activeCloses.set(channel, notifyClose);
              await delay;
              if (socket.destroyed) return;
            }
          }
          reply({
            channel,
            resize_notifications: notifications,
            terminal: {
              address: params.terminal,
              cols: machineTerminal?.cols ?? state.size.cols,
              rows: machineTerminal?.rows ?? state.size.rows,
            },
          });
          const grid = Buffer.alloc(4);
          channelAddress.set(channel, params.terminal);
          if (params.observe) observeChannels.add(channel);
          else activeChannels.add(channel);
          const viewerEntry: FixtureViewer = {
            socket,
            channel,
            address: params.terminal,
            observe: Boolean(params.observe),
            machine: attached?.machine?.name,
            closeFromServer: () => {
              socketViewers.delete(channel);
              state.attachedViewers.delete(viewerEntry);
              observeChannels.delete(channel);
              activeChannels.delete(channel);
              channelAddress.delete(channel);
              activeCloses.get(channel)?.();
              activeCloses.delete(channel);
              if (!socket.destroyed) {
                if (framed) socket.write(fixtureFrame(channel, 2, Buffer.alloc(0)));
                else socket.destroy();
              }
            },
          };
          socketViewers.set(channel, viewerEntry);
          if (!params.observe)
            resizeViewers(state, params.terminal, { cols: params.cols, rows: params.rows });
          state.attachedViewers.add(viewerEntry);
          const currentGrid = state.grids.get(params.terminal) ?? {
            cols: machineTerminal?.cols ?? state.size.cols,
            rows: machineTerminal?.rows ?? state.size.rows,
          };
          grid.writeUInt16LE(currentGrid.cols);
          grid.writeUInt16LE(currentGrid.rows, 2);
          if (params.observe && !remote) socket.write(fixtureFrame(channel, 3, grid));
          paintViewer(state, viewerEntry);
        }
      }
    });
  });
  fixture.listen(socketPath);
  await once(fixture, "listening");
  return {
    socketPath,
    extraAddresses: state.extra.map(({ address }) => address),
    floodAddresses: [] as string[],
    floodBytes: (_label: string) => 0,
    probeExtra: undefined,
    runChild: undefined,
    monitor: undefined,
    recoveryMonitor: undefined,
    direct: undefined,
    get: undefined,
    /** `terminal.run` calls received by the fixture (new terminals); check real core with `hc ls`. */
    runs: state.runs,
    serverStatus: undefined,
    /** Simulate core dropping document subscriptions: existing subscription connections close, and new snapshots arrive as usual after reconnect. */
    disconnect() {
      for (const subscriber of state.docSubscribers.keys()) subscriber.destroy();
      state.docSubscribers.clear();
      // Notify full-event subscribers to resync machine targets and terminal list.
      state.seq += 1;
      const missedPayload = {
        jsonrpc: "2.0",
        method: "missed",
        params: { seq: state.seq, terminals: snapshotTerminals(state) },
      };
      for (const [subscriber, sub] of state.terminalSubscribers) {
        sendEventNotification(subscriber, sub, missedPayload);
      }
    },
    /** Current number of subscriptions to core capable of receiving document events (sum of shared full-event and dedicated document subscriptions). */
    documentSubscribers: () => state.docSubscribers.size + state.terminalSubscribers.size,
    /** Count only dedicated `events.subscribe({ docs })` connections (should be 0 after SIGO-261 switches to the shared event source). */
    dedicatedDocumentSubscribers: () => state.docSubscribers.size,
    /** Update Agent state of a protocol fixture terminal; when `notify !== false`, also pushes core's `status` event (without status_ms). */
    reportAgent(
      address: string,
      status: { state: string; app?: string; kind?: string; msg?: string; title?: string } | null,
      options: { turn?: number; statusMs?: number; createdMs?: number; notify?: boolean } = {},
    ) {
      const existing = state.agentFacts.get(address);
      const next = {
        reported: true as const,
        status,
        created_ms: options.createdMs ?? existing?.created_ms ?? 1_000,
        status_ms: options.statusMs ?? Date.now(),
        turn: options.turn ?? (existing?.turn ?? 0) + 1,
      };
      state.agentFacts.set(address, next);
      if (options.notify !== false) {
        broadcastTerminalEvent(state, "status", address, {
          records: {},
          reported: true,
          status,
        });
      }
    },
    writeOutput(value: string) {
      for (const viewer of state.attachedViewers) {
        if (!viewer.socket.destroyed) {
          viewer.socket.write(fixtureFrame(viewer.channel, 0, Buffer.from(value)));
        }
      }
    },
    update(value: string) {
      state.keys += value;
      for (const viewer of state.attachedViewers) paintViewer(state, viewer);
    },
    /** Change connection state of an `hc machine` target (SIGO-200): used by disconnect, reconnect, and identity-conflict tests. */
    setMachineState(name: string, machineStateValue: string, since: number | null = null) {
      const machine = state.machineState.find((candidate) => candidate.name === name);
      if (!machine) throw new Error(`Unknown fixture machine: ${name}`);
      machine.state = machineStateValue;
      machine.since = since;
      for (const subscriber of state.docSubscribers.keys()) subscriber.destroy();
      state.docSubscribers.clear();
      // Notify full-event subscribers to resync machine targets and terminal list.
      state.seq += 1;
      const missedPayload = {
        jsonrpc: "2.0",
        method: "missed",
        params: { seq: state.seq, terminals: snapshotTerminals(state) },
      };
      for (const [subscriber, sub] of state.terminalSubscribers) {
        sendEventNotification(subscriber, sub, missedPayload);
      }
      // Real core machine disconnect closes forwarded channels; close only channels for that machine without destroying local/sibling machine channels on the multiplexed socket.
      if (machineStateValue !== "connected") {
        for (const viewer of state.attachedViewers) {
          if (viewer.machine !== name) continue;
          viewer.closeFromServer();
        }
      }
    },
    /** Change persistent id of a same-address/same-name machine target (SIGO-259): verifies identity changes do not bind the old target to a new core at the same address. */
    setMachineIdentity(
      name: string,
      id: string,
      options?: {
        state?: string;
        since?: number | null;
        why?: string | null;
        terminals?: readonly { address: string; name?: string; cwd?: string }[];
      },
    ) {
      const machine = state.machineState.find((candidate) => candidate.name === name);
      if (!machine) throw new Error(`Unknown fixture machine: ${name}`);
      machine.id = id;
      if (options?.state !== undefined) machine.state = options.state;
      if (options?.since !== undefined) machine.since = options.since;
      if (options?.why !== undefined) machine.why = options.why;
      if (options?.terminals) {
        machine.terminals = options.terminals.map(machineTerminal);
      }
      for (const viewer of state.attachedViewers) {
        if (viewer.machine !== name) continue;
        viewer.closeFromServer();
      }
      state.seq += 1;
      const missedPayload = {
        jsonrpc: "2.0",
        method: "missed",
        params: { seq: state.seq, terminals: snapshotTerminals(state) },
      };
      for (const [subscriber, sub] of state.terminalSubscribers) {
        sendEventNotification(subscriber, sub, missedPayload);
      }
    },
    /** Add a terminal to a fixture machine (simulates remote changes during disconnect, aligned by snapshot after recovery). */
    addMachineTerminal(name: string, terminal: { address: string; name?: string; cwd?: string }) {
      const machine = state.machineState.find((candidate) => candidate.name === name);
      if (!machine) throw new Error(`Unknown fixture machine: ${name}`);
      machine.terminals.push(machineTerminal(terminal));
    },
    /** Read hex keystrokes received by a specific terminal address (such as `t7`, `alpha/t1`, `beta/t1`). */
    targetProbe(address: string): { keys: string } {
      return { keys: Buffer.from(state.targetKeys.get(address) ?? "").toString("hex") };
    },
    /** Push new screen output only to viewers attached to the specified terminal address. */
    writeTargetOutput(address: string, value: string): number {
      let sent = 0;
      for (const viewer of state.attachedViewers) {
        if (viewer.address !== address || viewer.socket.destroyed) continue;
        viewer.socket.write(fixtureFrame(viewer.channel, 0, Buffer.from(value)));
        sent += 1;
      }
      return sent;
    },
    /** Change a terminal's cols/rows: local terminals emit core RESIZE notifications, machine terminals only update facts (observers poll on their own). */
    resizeTerminal(address: string, cols: number, rows: number) {
      const located = locate(state, address);
      const terminal = (located?.machine ? located.machine.terminals : state.terminals).find(
        ({ address: candidate }) => candidate === (located?.local ?? address),
      );
      if (!terminal) throw new Error(`Unknown fixture terminal: ${address}`);
      terminal.cols = cols;
      terminal.rows = rows;
      if (!located?.machine) resizeViewers(state, address, { cols, rows });
    },
    /** Terminal addresses on a fixture machine (without machine prefix). */
    machineAddresses(name: string): string[] {
      return (
        state.machineState
          .find((candidate) => candidate.name === name)
          ?.terminals.map(({ address }) => address) ?? []
      );
    },
    /** Edit shared layout directly on the target machine (bypassing local core) to simulate remote writes by another client while disconnected. */
    writeMachineDocument(name: string, value: unknown): number {
      const machine = state.machineState.find((candidate) => candidate.name === name);
      if (!machine) throw new Error(`Unknown fixture machine: ${name}`);
      const version = (machine.document?.version ?? 0) + 1;
      machine.document = { version, value };
      return version;
    },
    /** PTY dimensions and keystrokes recorded by the fixture, matching real probe shape (no probe process, `pid` is undefined). */
    probe: async (): Promise<ProbeReading> => ({
      pid: undefined,
      grid: [state.size.cols, state.size.rows],
      keys: Buffer.from(state.keys).toString("hex"),
    }),
    async stop() {
      for (const socket of state.sockets) socket.destroy();
      const closed = once(fixture, "close");
      fixture.close();
      await closed;
    },
  };
}

export type ProtocolFixture = Awaited<ReturnType<typeof startProtocolFixture>>;
