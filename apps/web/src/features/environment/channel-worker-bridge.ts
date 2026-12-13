import { markPhase } from "@sigo/relay/client";

import {
  channelPortOutputSchema,
  type CarrierCredential,
  type ChannelPortInput,
  type ChannelPortOutput,
  type ChannelScope,
} from "./channel-port.ts";

let workerPort: MessagePort | undefined;

function portForPage(): MessagePort {
  if (workerPort) return workerPort;
  if (typeof SharedWorker === "function") {
    try {
      const shared = new SharedWorker(new URL("./channel.worker.ts", import.meta.url), {
        name: "sigo-secure-channel",
        type: "module",
      });
      workerPort = shared.port;
      workerPort.start();
      return workerPort;
    } catch {
      // A sandboxed browser may expose SharedWorker without allowing it in this context.
    }
  }
  const worker = new Worker(new URL("./channel.worker.ts", import.meta.url), { type: "module" });
  const { port1, port2 } = new MessageChannel();
  worker.postMessage("initialize", [port2]);
  workerPort = port1;
  workerPort.start();
  return workerPort;
}

type Update = Extract<ChannelPortOutput, { kind: "status" | "inbox" }>;

export interface WebInboxAttachment {
  detach(): void;
  retire(): void;
}

export function attachWebInbox(
  scope: ChannelScope,
  readCredential: (signal: AbortSignal) => Promise<CarrierCredential>,
  update: (event: Update) => void,
): WebInboxAttachment {
  const port = portForPage();
  const id = crypto.randomUUID();
  const lifetime = new AbortController();
  const { signal } = lifetime;
  function send(command: ChannelPortInput) {
    if (!signal.aborted) port.postMessage(command);
  }
  function probe() {
    send({ kind: "probe", id });
  }
  function detach() {
    send({ kind: "detach", id });
    lifetime.abort();
  }
  port.addEventListener(
    "message",
    (event: MessageEvent<unknown>) => {
      const decoded = channelPortOutputSchema.safeParse(event.data);
      if (!decoded.success || decoded.data.id !== id || signal.aborted) return;
      const message = decoded.data;
      if (message.kind === "credentials") {
        void readCredential(signal).then(
          (credential) => send({ kind: "credentials", id, request: message.request, credential }),
          () => send({ kind: "credentials", id, request: message.request }),
        );
      } else if (message.kind === "phase") {
        if (import.meta.env.DEV || import.meta.env.VITE_SIGO_TEST_HOOKS === "1")
          markPhase(scope.environmentId, message.phase, message.at - performance.timeOrigin);
      } else update(message);
    },
    { signal },
  );
  window.addEventListener("online", probe, { signal });
  document.addEventListener("visibilitychange", probe, { signal });
  window.addEventListener(
    "pagehide",
    (event) => {
      if (!event.persisted) detach();
    },
    { signal },
  );
  send({ kind: "attach", id, scope });
  return {
    detach,
    retire() {
      send({ kind: "retire", id });
      lifetime.abort();
    },
  };
}
