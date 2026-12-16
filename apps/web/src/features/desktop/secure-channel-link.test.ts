import { expect, test } from "vitest";

import type { DesktopWorkbench } from "./desktop-workbench.ts";
import { requestDesktopSecureChannel } from "./secure-channel-link.ts";

// Desktop offers this computer's Host daemon as a port or as unavailable, nothing else (ADR-0083).

function desktop(link: unknown, ports: () => MessagePort[] = () => []): DesktopWorkbench {
  return {
    secureChannel: {
      connect(request: string) {
        window.dispatchEvent(
          new MessageEvent("message", {
            source: window,
            data: { sigo: "secure-channel-link", request, link },
            ports: ports(),
          }),
        );
      },
    },
  } as unknown as DesktopWorkbench;
}

test("a port offer resolves with the transferred port", async () => {
  const { port1 } = new MessageChannel();
  const link = await requestDesktopSecureChannel(
    desktop({ kind: "port" }, () => [port1]),
    AbortSignal.timeout(1_000),
  );
  expect(link).toEqual({ kind: "port", port: port1 });
  port1.close();
});

test("an unavailable offer, or a port offer without a port, resolves as unavailable", async () => {
  for (const link of [{ kind: "unavailable" }, { kind: "port" }])
    expect(await requestDesktopSecureChannel(desktop(link), AbortSignal.timeout(1_000))).toEqual({
      kind: "unavailable",
    });
});

test("a WebSocket offer is not a valid link and is ignored", async () => {
  const offer = desktop({ kind: "websocket", origin: "http://127.0.0.1:4100" });
  await expect(requestDesktopSecureChannel(offer, AbortSignal.timeout(50))).rejects.toThrow(
    "timeout",
  );
});
