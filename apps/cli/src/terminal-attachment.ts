import type { Writable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import type { ReadStream, WriteStream } from "node:tty";

import {
  CLI_TERMINAL_MOUNT_ID,
  openNativeTerminalAttach,
  terminalAttachStatusSchema,
  type NativeTerminalAttachment,
  type TerminalAttachCall,
} from "@sigo/host-daemon/protocol-client";
import {
  decodeTerminalRecords,
  encodeTerminalRecord,
  MAX_TERMINAL_INPUT_CHUNK_BYTES,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordError,
  type ControlRecord,
  type DownstreamRecord,
  type InputReceipt,
  type TerminalGrid,
  type TerminalResumeCursor,
  type UpstreamRecord,
} from "@sigo/terminals/contract";

import { cloudTerminalTimeout } from "./cloud-terminal-attach.ts";
import { rejectRemoteComputer } from "./computers.ts";
import type { CliContext } from "./context.ts";
import type { CliOutput } from "./contract.ts";
import { CliFailure } from "./output.ts";

const mountId = CLI_TERMINAL_MOUNT_ID;
const reconnectDelays = [100, 250, 500, 1_000, 2_000];
const maxQueuedInput = 16 * 1024;
const inputLifetimeMs = 10_000;
const reconnectWindowMs = 30_000;
export const attachSignals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;

function writeOutput(output: Writable, data: Uint8Array | string) {
  // Resolve only once the writable completed the bytes. The resume offset is advanced afterward.
  return new Promise<void>((resolve, reject) =>
    output.write(data, (error) => (error ? reject(error) : resolve())),
  );
}

function grid(geometry: WriteStream | undefined): TerminalGrid {
  const [cols, rows] = geometry?.getWindowSize() ?? [80, 24];
  return { cols: Math.min(cols || 80, 65535), rows: Math.min(rows || 24, 65535) };
}

function sameGrid(a: TerminalGrid | undefined, b: TerminalGrid) {
  return a?.cols === b.cols && a.rows === b.rows;
}

class Attachment {
  readonly #context: CliContext;
  readonly #call: TerminalAttachCall;
  readonly #input: ReadStream;
  readonly #output: Writable;
  readonly #geometry: WriteStream | undefined;
  #link: NativeTerminalAttachment | undefined;
  #cursor: TerminalResumeCursor | undefined;
  #mounted = false;
  #ready = false;
  #resumeControl = false;
  #epoch: number | undefined;
  #size: TerminalGrid | undefined;
  #resizeTimer: ReturnType<typeof setTimeout> | undefined;
  #seq = 0;
  #sent: number | undefined;
  #takeId = 0;
  #take: { id: number; resume: boolean } | undefined;
  #queue: Uint8Array[] = [];
  #queued = 0;
  #expires = 0;
  #approval: CliFailure | undefined;

  constructor(
    context: CliContext,
    call: TerminalAttachCall,
    input: ReadStream,
    output: Writable,
    geometry: WriteStream | undefined,
  ) {
    this.#context = context;
    this.#call = call;
    this.#input = input;
    this.#output = output;
    this.#geometry = geometry;
  }

  async run(signal: AbortSignal, deadline?: AbortSignal) {
    let attempts = 0;
    let reconnectUntil = 0;
    while (!signal.aborted) {
      if (!this.#cursor && deadline?.aborted) throw cloudTerminalTimeout();
      try {
        const ended = await this.#connect(signal, this.#cursor ? undefined : deadline);
        if (ended) return;
      } catch (error) {
        if (signal.aborted) break;
        if (error instanceof CliFailure) throw error;
        if (error instanceof TerminalRecordError)
          throw new CliFailure(
            "failed",
            "The Computer sent invalid Terminal records.",
            "sigo status",
          );
      } finally {
        this.#link?.close();
        this.#link = undefined;
        clearTimeout(this.#resizeTimer);
        this.#resizeTimer = undefined;
      }
      if (signal.aborted) break;
      if (this.#approval) throw this.#approval;
      if (!this.#cursor && deadline?.aborted) throw cloudTerminalTimeout();
      if (this.#mounted) {
        attempts = 0;
        reconnectUntil = Date.now() + reconnectWindowMs;
        this.#report("reconnecting");
      }
      this.#lost();
      const waitingForCloud = !this.#cursor && deadline !== undefined;
      const wait =
        reconnectDelays[attempts++] ??
        (waitingForCloud || Date.now() < reconnectUntil ? 2_000 : undefined);
      if (wait === undefined)
        throw new CliFailure(
          "computer_offline",
          "Could not connect to the selected Terminal.",
          "sigo status",
        );
      const pauseSignal = waitingForCloud ? AbortSignal.any([signal, deadline]) : signal;
      await delay(wait, undefined, { signal: pauseSignal }).catch((error: unknown) => {
        if (!pauseSignal.aborted) throw error;
      });
    }
    if (this.#approval) throw this.#approval;
  }

  async #connect(signal: AbortSignal, deadline?: AbortSignal): Promise<boolean> {
    const pending = new AbortController();
    const expire = () => pending.abort();
    const attempt = deadline ? AbortSignal.any([signal, pending.signal]) : signal;
    deadline?.addEventListener("abort", expire, { once: true });
    if (deadline?.aborted) expire();
    let readiness: ReturnType<typeof setTimeout> | undefined;
    let hello = false;
    try {
      const link = await openNativeTerminalAttach(
        this.#context.stateDirectory,
        this.#call,
        attempt,
      );
      this.#link = link;
      // A transport with no accepted mount eventually falls through to the reconnect backoff.
      readiness = setTimeout(() => link.close(), 20_000).unref();
      for await (const message of link.messages) {
        if (!message.binary) {
          this.#status(message.bytes, deadline !== undefined);
          continue;
        }
        for (const record of decodeTerminalRecords(message.bytes, "down")) {
          if (!hello) {
            if (record.kind !== "hello" || record.version < TERMINAL_RECORDS_VERSION)
              throw new CliFailure(
                "failed",
                "Update the Computer service to attach.",
                "sigo update",
              );
            hello = true;
            if (this.#call.scope === "remote")
              this.#send({ kind: "budget", bytesPerSecond: 2 * 1024 * 1024 });
            this.#send({
              kind: "mount",
              mountId,
              visible: true,
              reference: this.#call.reference,
              resume: this.#cursor ? { cursor: this.#cursor } : {},
            });
            continue;
          }
          if (record.kind === "resume_started") {
            clearTimeout(readiness);
            deadline?.removeEventListener("abort", expire);
          }
          const result = await this.#receive(record);
          if (result !== undefined) return result;
        }
      }
      return false;
    } finally {
      clearTimeout(readiness);
      deadline?.removeEventListener("abort", expire);
    }
  }

  #status(bytes: Buffer, waitingForCloud: boolean) {
    const status = terminalAttachStatusSchema.parse(JSON.parse(bytes.toString("utf8")));
    if (status.kind === "approval_required") {
      this.#approval = new CliFailure(
        "approval_required",
        `Request ${status.requestId} is waiting for approval in the Inbox.`,
        "Keep this attachment open and approve the Request.",
        status.requestId,
      );
      this.#report("approval_required", this.#approval.message, status.requestId);
      return;
    }
    if (status.kind === "error") {
      const { code } = status;
      switch (code) {
        case "computer_offline":
        case "failed":
          if (this.#cursor || waitingForCloud)
            throw new Error("Terminal route is temporarily unavailable.");
          break;
        case "invalid_request":
          throw new CliFailure(
            "failed",
            "The Computer refused the Terminal attachment.",
            "sigo status",
          );
        case "approval_unavailable":
          throw new CliFailure(
            "failed",
            "The Computer could not accept another approval Request.",
            "sigo inbox",
          );
        case "caller_identity_unavailable":
          throw new CliFailure(
            "failed",
            "The Computer could not identify this caller.",
            "sigo status",
          );
      }
      rejectRemoteComputer({ kind: "error", code }, this.#call.reference.environmentId);
    }
    rejectRemoteComputer(status, this.#call.reference.environmentId);
  }

  async #receive(record: DownstreamRecord): Promise<boolean | undefined> {
    if ("mountId" in record && record.mountId !== mountId)
      throw new TerminalRecordError("out_of_range", "attach mount");
    switch (record.kind) {
      case "resume_started": {
        if (this.#cursor && record.snapshot) {
          this.#resumeControl = false;
          this.#dropInput("Terminal history was refreshed. Queued input was dropped.");
          this.#report("notice", "Terminal history was refreshed.");
        }
        this.#cursor = { id: record.id, offset: record.offset };
        this.#mounted = true;
        this.#report("observing");
        return;
      }
      case "output":
        if (!this.#cursor) throw new TerminalRecordError("out_of_range", "attach cursor");
        const output: CliOutput = {
          schemaVersion: 1,
          type: "terminal_attach_data",
          encoding: "base64",
          data: this.#context.output.json ? Buffer.from(record.data).toString("base64") : "",
        };
        await writeOutput(
          this.#output,
          this.#context.output.json ? JSON.stringify(output) + "\n" : record.data,
        ).catch(() => {
          throw new CliFailure("failed", "Could not write Terminal output.", "sigo terminal view");
        });
        this.#cursor.offset += record.data.byteLength;
        return;
      case "control":
        this.#control(record);
        return;
      case "input_receipt":
        this.#receipt(record);
        return;
      case "unmounted":
        if (record.reason === "terminal_ended" || record.reason === "unmounted") return true;
        if (record.reason === "core_unavailable") return false;
        throw new CliFailure(
          "failed",
          "The selected Terminal is unavailable.",
          "sigo terminal list",
        );
      case "end":
        if (record.reason === "access_revoked" || record.reason === "session_ended")
          throw new CliFailure("failed", "Terminal access ended.", "sigo computer connect");
        if (record.reason === "protocol_error")
          throw new TerminalRecordError("unknown_type", "attach channel ended");
        return false;
    }
  }

  #lost() {
    this.#resumeControl ||= this.#epoch !== undefined || this.#take?.resume === true;
    this.#epoch = undefined;
    this.#ready = false;
    this.#mounted = false;
    this.#take = undefined;
    this.#size = undefined;
    this.#input.resume();
    if (this.#sent !== undefined) {
      this.#sent = undefined;
      this.#queue = [];
      this.#queued = 0;
      this.#report("notice", "Terminal input was not confirmed. It will not be sent again.");
    } else if (!this.#resumeControl) {
      this.#dropInput("Terminal disconnected. Queued input was dropped.");
    }
  }

  #control(record: ControlRecord) {
    if (!this.#mounted) throw new TerminalRecordError("out_of_range", "attach control");
    this.#ready = true;
    const take = this.#take;
    if (take && record.takeId === take.id) {
      this.#take = undefined;
      this.#approval = undefined;
      this.#resumeControl = false;
      if (record.take === "taken" && record.owner === "self") {
        this.#epoch = record.epoch;
        this.#report("controlling");
        this.#resize();
        this.#flush();
      } else {
        this.#dropInput("Could not take control. Queued input was dropped.");
      }
      return;
    }

    if (this.#epoch !== undefined && (record.epoch !== this.#epoch || record.owner !== "self")) {
      this.#epoch = undefined;
      this.#dropInput("Terminal control changed. Queued input was dropped.");
    }
    if (this.#resumeControl && !take) {
      if (record.owner === "other") {
        this.#resumeControl = false;
        this.#dropInput("Another viewer took control. Queued input was dropped.");
      } else this.#requestTake(true);
    } else if (!take) this.#flush();
  }

  #receipt(record: InputReceipt) {
    if (record.seq !== this.#sent) return;
    this.#sent = undefined;
    if (record.result === "rejected") {
      this.#epoch = undefined;
      this.#dropInput("Remaining Terminal input was dropped.");
      this.#report(
        "notice",
        record.reason === "outcome_unknown"
          ? "Terminal input was not confirmed. It will not be sent again."
          : "Terminal input was rejected. Type again to take control.",
      );
    } else this.#flush();
  }

  #dropInput(message: string) {
    if (this.#queued) this.#report("notice", message);
    this.#queue = [];
    this.#queued = 0;
    this.#input.resume();
  }

  input(data: Buffer) {
    if (!data.length) return;
    if (!this.#ready && this.#queued + data.length > maxQueuedInput) {
      this.#report("notice", "Terminal input queue is full. New input was dropped.");
      return;
    }
    if (!this.#queued) this.#expires = Date.now() + inputLifetimeMs;
    this.#queue.push(data);
    this.#queued += data.length;
    if (this.#ready && this.#queued >= maxQueuedInput) this.#input.pause();
    this.#flush();
  }

  #flush() {
    if (!this.#queued || !this.#ready || this.#take || this.#sent !== undefined) return;
    if (Date.now() > this.#expires) {
      this.#dropInput("Queued Terminal input expired.");
      return;
    }
    if (this.#epoch === undefined) {
      this.#requestTake(false);
      return;
    }
    const bytes = this.#queue.shift();
    if (!bytes) return;
    const data = bytes.subarray(0, MAX_TERMINAL_INPUT_CHUNK_BYTES);
    if (data.length < bytes.length) this.#queue.unshift(bytes.subarray(data.length));
    this.#queued -= data.length;
    if (this.#queued < maxQueuedInput) this.#input.resume();
    this.#sent = ++this.#seq;
    this.#send({ kind: "input", mountId, epoch: this.#epoch, seq: this.#sent, data });
  }

  #requestTake(resume: boolean) {
    const id = ++this.#takeId;
    this.#take = { id, resume };
    this.#size = grid(this.#geometry);
    this.#send({
      kind: "take",
      mountId,
      takeId: id,
      ...this.#size,
      ...(resume && { resume: true }),
    });
  }

  resize() {
    clearTimeout(this.#resizeTimer);
    if (this.#epoch !== undefined) this.#resizeTimer = setTimeout(() => this.#resize(), 25);
  }

  #resize() {
    const size = grid(this.#geometry);
    if (this.#epoch === undefined || sameGrid(this.#size, size)) return;
    this.#size = size;
    this.#send({ kind: "resize", mountId, epoch: this.#epoch, ...size });
  }

  #report(
    state: Extract<CliOutput, { type: "terminal_attach_status" }>["state"],
    message?: string,
    requestId?: string,
  ) {
    if (this.#context.output.json) {
      this.#context.output.record({
        schemaVersion: 1,
        type: "terminal_attach_status",
        state,
        ...(message && { message }),
        ...(requestId && { requestId }),
      });
    } else if (message) this.#context.output.progress(message);
  }

  #send(record: UpstreamRecord) {
    const link = this.#link;
    if (link) void link.send(encodeTerminalRecord(record)).catch(() => link.close());
  }
}

export async function runTerminalAttachment(
  context: CliContext,
  call: TerminalAttachCall,
  input: ReadStream,
  output: Writable,
  geometry: WriteStream | undefined,
  deadline?: AbortSignal,
): Promise<void> {
  const attachment = new Attachment(context, call, input, output, geometry);
  const lifetime = new AbortController();
  const stop = () => lifetime.abort();
  const wasRaw = input.isRaw;
  const wasPaused = input.isPaused();
  const onData = (value: Buffer) => attachment.input(value);
  const onResize = () => attachment.resize();
  try {
    for (const signal of attachSignals) process.on(signal, stop);
    geometry?.on("resize", onResize);
    output.on("error", stop);
    input.once("end", stop);
    input.on("error", stop);
    input.setRawMode(true);
    input.on("data", onData);
    input.resume();
    await attachment.run(lifetime.signal, deadline);
  } finally {
    lifetime.abort();
    input.off("data", onData);
    input.off("end", stop);
    input.off("error", stop);
    geometry?.off("resize", onResize);
    output.off("error", stop);
    for (const signal of attachSignals) process.off(signal, stop);
    input.setRawMode(wasRaw);
    if (wasPaused) input.pause();
    else input.unref();
  }
}
