import { expect, test } from "nsh/test";

import { signOutDeletes } from "./sign-out.ts";

test("the question before a sign-out counts the messages that only this Mac has", () => {
  expect(signOutDeletes(0)).toBe(undefined);
  expect(signOutDeletes(1)).toBe("1 message that waits on this Mac is deleted.");
  expect(signOutDeletes(3)).toBe("3 messages that wait on this Mac are deleted.");
});
