import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";

import { z } from "zod";

const decimal = z.string().regex(/^\d+$/);
export const windowFrameSchema = z.object({
  type: z.literal("frame"),
  sequence: z.number().int(),
  status: z.string(),
  displayNs: decimal.optional(),
  callbackNs: decimal,
  file: z
    .string()
    .regex(/^frame-\d+\.png$/)
    .optional(),
  discarded: z.boolean().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
});
type WindowFrame = z.infer<typeof windowFrameSchema>;

/** Static frames may omit PNGs, while complete frames missing an image or frames explicitly discarded on encode must be recorded. */
export function incompleteCapture(frame: WindowFrame) {
  return (
    frame.discarded === true ||
    ["blank", "suspended", "unknown"].includes(frame.status) ||
    (frame.status === "complete" && !frame.file)
  );
}
const protocol = z.discriminatedUnion("type", [
  windowFrameSchema,
  z.object({ type: z.literal("clock"), id: z.string(), machNs: decimal }),
  z.object({ type: z.literal("error"), message: z.string() }),
  z.object({
    type: z.literal("config"),
    pid: z.number(),
    windowID: z.number(),
    width: z.number(),
    height: z.number(),
  }),
  z.object({ type: z.literal("preflight"), screenCapture: z.boolean() }),
  z.object({ type: z.literal("stopped") }),
]);

/** The sampler only accepts the PID and native window ID provided by Electron for this run; all raw timestamps are kept in ndjson. */
export function startWindowCapture(
  binary: string,
  pid: number,
  windowID: number,
  directory: string,
  options: { srgb?: boolean } = {},
) {
  const args = ["--capture", String(pid), String(windowID), directory];
  if (options.srgb) args.push("--srgb");
  const child = spawn(binary, args, {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const frames: WindowFrame[] = [];
  const replies = new Map<string, { receive: bigint; mach: bigint }>();
  let failure: Error | undefined;
  let closed = false;
  const exit = new Promise<void>((resolve) => {
    child.once("error", (error) => {
      failure = error;
    });
    child.once("close", (code) => {
      closed = true;
      if (code !== 0) failure ??= new Error("窗口采样退出 " + code);
      resolve();
    });
  });
  child.stdin.on("error", (error) => {
    failure ??= error;
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    const receive = process.hrtime.bigint();
    try {
      appendFileSync(join(directory, "window.ndjson"), line + "\n");
      const raw: unknown = JSON.parse(line);
      z.object({ version: z.literal(1) }).parse(raw);
      const event = protocol.parse(raw);
      if (event.type === "error") failure = new Error(event.message);
      if (event.type === "preflight" && !event.screenCapture)
        failure = new Error("屏幕录制预检未通过");
      if (event.type === "config" && (event.pid !== pid || event.windowID !== windowID))
        failure = new Error("窗口采样归属不匹配");
      if (event.type === "frame") frames.push(event);
      if (event.type === "clock") replies.set(event.id, { receive, mach: BigInt(event.machNs) });
    } catch (error) {
      failure = error instanceof Error ? error : new Error(String(error));
    }
  });
  const wait = async (ready: () => boolean) => {
    const deadline = Date.now() + 10_000;
    while (!ready()) {
      if (failure) throw failure;
      if (closed || Date.now() > deadline) throw Error("窗口采样器未返回所需数据");
      await delay(2);
    }
  };
  let sequence = 0;
  return {
    frames,
    ready: () => wait(() => frames.some((f) => f.file && f.displayNs)),
    async synchronize() {
      const intervals = [];
      for (let i = 0; i < 7; i++) {
        const id = String(++sequence);
        const send = process.hrtime.bigint();
        child.stdin.write(id + "\n");
        await wait(() => replies.has(id));
        const { receive, mach } = replies.get(id)!;
        intervals.push({
          low: Number(mach - receive),
          high: Number(mach - send),
          rtt: Number(receive - send),
          send: String(send),
          receive: String(receive),
          mach: String(mach),
        });
      }
      return intervals.toSorted((a, b) => a.rtt - b.rtt);
    },
    async stop() {
      if (!closed && !child.stdin.writableEnded) child.stdin.end("stop\n");
      const deadline = setTimeout(() => child.kill("SIGKILL"), 12_000);
      try {
        await exit;
      } finally {
        clearTimeout(deadline);
      }
      if (failure) throw failure;
    },
  };
}
