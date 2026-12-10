import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

import { z } from "zod";

// JSON-RPC 2.0 over an agent's stdio, one message per line: the transport of the Agent Client Protocol (ACP).

const messageSchema = z.looseObject({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number(), message: z.string() }).optional(),
});

/** The agent answered a request with a JSON-RPC error, or exited before answering. */
export class AcpError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.code = code;
  }
}

export interface AcpConnection {
  request(method: string, params: unknown): Promise<unknown>;
  /** Sends a notification, which the agent does not answer (`session/cancel`). */
  notify(method: string, params: unknown): void;
  /** Settles once the agent process is gone. */
  readonly exited: Promise<void>;
  close(): void;
}

export function startAcpAgent(
  command: readonly string[],
  options: {
    readonly cwd: string;
    readonly onNotification: (method: string, params: unknown) => void;
    /** Answers a request from the agent; undefined refuses it as a method the client does not support. */
    readonly onRequest: (method: string, params: unknown) => Promise<unknown>;
  },
): AcpConnection {
  const [program = "", ...args] = command;
  // The agent's stderr is its own log; it is not read, so it must not fill a pipe and stall the agent.
  const child = spawn(program, args, { cwd: options.cwd, stdio: ["pipe", "pipe", "ignore"] });
  const pending = new Map<
    number | string,
    { resolve: (value: unknown) => void; reject: (error: Error) => void }
  >();
  let next = 1;
  const send = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  // Writing after the agent exited fails with EPIPE; the exit already rejected what was pending.
  child.stdin.on("error", () => undefined);
  const exited = new Promise<void>((resolve) => {
    const gone = () => {
      // A plain Error: an exit is not an answer from the agent, so it never reads as one of its error codes.
      for (const { reject } of pending.values()) reject(new Error("The agent exited"));
      pending.clear();
      resolve();
    };
    child.once("exit", gone);
    child.once("error", gone);
  });

  const lines = createInterface({ input: child.stdout });
  // readline re-emits stdout's errors; the process exit settles everything pending.
  lines.on("error", () => undefined);
  lines.on("line", (line) => {
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      return;
    }
    const message = messageSchema.safeParse(json);
    if (!message.success) return;
    const { id, method, params, result, error } = message.data;
    if (method === undefined) {
      if (id === undefined) return;
      const waiter = pending.get(id);
      pending.delete(id);
      if (error) waiter?.reject(new AcpError(error.code, error.message));
      else waiter?.resolve(result);
      return;
    }
    if (id === undefined) return options.onNotification(method, params);
    options.onRequest(method, params).then(
      (answer) =>
        send(
          answer === undefined
            ? { id, error: { code: -32601, message: `${method} is not supported` } }
            : { id, result: answer },
        ),
      (failure: unknown) =>
        send({
          id,
          error: { code: -32603, message: failure instanceof Error ? failure.message : "failed" },
        }),
    );
  });

  return {
    request(method, params) {
      const id = next++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        send({ id, method, params });
      });
    },
    notify: (method, params) => send({ method, params }),
    exited,
    close: () => child.kill(),
  };
}
