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

test.each([["支付"], ["shopX 支付"], ["Команда"], ["Login"], ["!!!"], ["a"]])(
  "%s has no address of its own",
  (name) => {
    expect(workspaceAddressFrom(name)).toBeUndefined();
  },
);

test("A non-Latin name uses the Workspace key", () => {
  expect(workspaceAddressFrom("支付", "ZF")).toBe("zf");
  expect(workspaceAddressFrom("shopX 支付", "ZF")).toBe("zf");
  expect(workspaceAddressFrom("Payments Team", "PAY")).toBe("payments-team");
  expect(workspaceAddressFrom("AB", "PAY")).toBe("ab");
  expect(workspaceAddressFrom("Docs", "DOC")).toBe("docs-2");
});
