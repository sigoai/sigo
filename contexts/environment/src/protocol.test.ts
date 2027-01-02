import { expect, it } from "vitest";

import { environmentHello, negotiateEnvironmentProtocol } from "./contract.ts";

it("selects the highest common version and only mutually advertised capabilities", () => {
  expect(
    negotiateEnvironmentProtocol(
      { protocolVersion: [2, 6, 4], appVersion: "2.0.0", features: ["status", "resume"] },
      { protocolVersion: [1, 4, 2], appVersion: "1.8.1", features: ["preview", "resume"] },
    ),
  ).toEqual({ kind: "compatible", protocolVersion: 4, features: ["resume"] });
});

it.each([
  { clientVersion: 2, daemonVersion: 1, action: "update_daemon" },
  { clientVersion: 1, daemonVersion: 2, action: "update_client" },
])("asks the older peer to update ($action)", ({ clientVersion, daemonVersion, action }) => {
  expect(
    negotiateEnvironmentProtocol(
      { protocolVersion: [clientVersion], appVersion: "1.0.0", features: [] },
      { protocolVersion: [daemonVersion], appVersion: "2.0.0", features: [] },
    ),
  ).toEqual({ kind: "incompatible", action });
});

it("requires the same Workspace replica protocol on both sides", () => {
  const current = environmentHello("2.0.0");
  const old = { protocolVersion: [12], appVersion: "1.0.0", features: [] };
  expect(current.protocolVersion).toEqual([13]);
  expect(negotiateEnvironmentProtocol(current, old)).toEqual({
    kind: "incompatible",
    action: "update_daemon",
  });
  expect(negotiateEnvironmentProtocol(old, current)).toEqual({
    kind: "incompatible",
    action: "update_client",
  });
});
