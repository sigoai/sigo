import { expect, test } from "vitest";

import { workspaceAddressFrom } from "../src/contract/workspace-address.ts";

test.each([
  ["shopX", "shopx"],
  ["Payments Team", "payments-team"],
  ["  R&D / Tools!  ", "r-d-tools"],
  ["Ann's Café", "anns-cafe"],
  ["team-2", "team-2"],
])("a Workspace called %s is found at %s", (name, address) => {
  expect(workspaceAddressFrom(name)).toBe(address);
});

test.each([["支付"], ["shopX 支付"], ["Команда"], ["ab"], ["Login"], ["!!!"], ["a".repeat(64)]])(
  "%s has no address of its own",
  (name) => {
    expect(workspaceAddressFrom(name)).toBeUndefined();
  },
);
