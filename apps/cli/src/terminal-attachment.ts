import type { Writable } from "node:stream";
import type { ReadStream, WriteStream } from "node:tty";

import type { TerminalAttachCall } from "@sigo/host-daemon/protocol-client";

import type { CliContext } from "./context.ts";
import { Attachment } from "./terminal-attachment-session.ts";

export const attachSignals = ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const;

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
