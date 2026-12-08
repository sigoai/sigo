import { expect, it } from "vitest";

import { resolveMobileLaunch } from "./mobile-launch.ts";
import { terminalLink } from "./terminal-link.ts";

const service = new URL("https://sigo.example");
const reference = { environmentId: "computer", coreId: "core", address: "stored" };
const stored = terminalLink(service, "computer", reference);
const incoming = terminalLink(service, "computer", { ...reference, address: "incoming" });

it("restores the terminal in the launch snapshot when there is no incoming navigation", () => {
  expect(resolveMobileLaunch(null, false, service, stored.href)).toEqual({
    destination: { kind: "terminal", link: stored },
    fromLink: false,
  });
  expect(
    resolveMobileLaunch(null, false, new URL("https://other.example"), stored.href).destination,
  ).toBeUndefined();
});

it("gives incoming links precedence and retains the restored terminal beneath a push response", () => {
  expect(resolveMobileLaunch(incoming.href, false, service, stored.href)).toEqual({
    destination: { kind: "terminal", link: incoming },
    fromLink: true,
  });
  expect(resolveMobileLaunch("sigo://inbox", false, service, stored.href)).toEqual({
    destination: { kind: "inbox" },
    fromLink: true,
  });
  expect(resolveMobileLaunch(incoming.href, true, service, stored.href)).toEqual({
    destination: { kind: "terminal", link: stored },
    fromLink: false,
  });
});
