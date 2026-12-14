import { createChannelWorkerHost } from "./channel-worker-host.ts";

const attach = createChannelWorkerHost();
globalThis.addEventListener("connect", (event: Event) => {
  if (event instanceof MessageEvent && event.ports[0]) attach(event.ports[0]);
});
globalThis.addEventListener("message", (event: Event) => {
  if (event instanceof MessageEvent && event.data === "initialize" && event.ports[0])
    attach(event.ports[0]);
});
