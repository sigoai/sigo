import { expect, test } from "vitest";

import { resolveDevSigningIdentity, selectDevSigningIdentity } from "./dev-signing.ts";

const FIRST = "A".repeat(40);
const SECOND = "B".repeat(40);
const DISTRIBUTION = "0".repeat(40);

test("picks the same Apple Development certificate regardless of listing order", () => {
  const line = (index: number, hash: string, name: string) => `  ${index}) ${hash} "${name}"`;
  const first = "Apple Development: Dev One (AAAAAAAAAA)";
  const second = "Apple Development: Dev Two (BBBBBBBBBB)";
  const distribution = "Apple Distribution: Example (CCCCCCCCCC)";
  const listing = [
    line(1, SECOND, second),
    line(2, DISTRIBUTION, distribution),
    line(3, FIRST, first),
    "     3 valid identities found",
  ];
  expect(selectDevSigningIdentity(listing.join("\n"))).toBe(FIRST);
  expect(selectDevSigningIdentity(listing.toReversed().join("\n"))).toBe(FIRST);
});

test("finds nothing without an Apple Development certificate", () => {
  expect(selectDevSigningIdentity("     0 valid identities found\n")).toBeUndefined();
  expect(
    selectDevSigningIdentity(`  1) ${DISTRIBUTION} "Apple Distribution: Example (CCCCCCCCCC)"`),
  ).toBeUndefined();
});

test("an explicit identity wins", () => {
  expect(resolveDevSigningIdentity({ SIGO_DEV_SIGN_IDENTITY: " Custom " })).toBe("Custom");
});
