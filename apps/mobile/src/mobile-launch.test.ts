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

it("resolves universal and custom-scheme Workspace join links", () => {
  expect(
    resolveMobileLaunch("https://sigo.sh/join/inv_token_1", false, service, stored.href),
  ).toEqual({
    destination: { kind: "workspace_join", token: "inv_token_1", source: "invitation" },
    fromLink: true,
  });
  expect(
    resolveMobileLaunch(
      "sigo://join/lnk_reusable_9?service=https%3A%2F%2Fsigo.example",
      false,
      service,
      stored.href,
    ),
  ).toEqual({
    destination: {
      kind: "workspace_join",
      token: "lnk_reusable_9",
      source: "link",
      service,
    },
    fromLink: true,
  });
});
