import { expect, test } from "vitest";

import { parseWorkspaceArguments, WorkspaceUsageError } from "./arguments.ts";

test("without arguments the data choice stays open and the browser opens", () => {
  expect(parseWorkspaceArguments([])).toEqual({
    isolated: false,
    data: undefined,
    reset: false,
    open: true,
    help: false,
  });
});

test("reads every option, also after the -- that pnpm passes through", () => {
  expect(parseWorkspaceArguments(["--", "--isolated", "--data", "large", "--no-open"])).toEqual({
    isolated: true,
    data: "large",
    reset: false,
    open: false,
    help: false,
  });
  expect(parseWorkspaceArguments(["--reset", "--data=empty"])).toMatchObject({
    data: "empty",
    reset: true,
  });
});

test.each([
  [["--data", "huge"], /demo, empty, large/],
  [["--data"], /--data/],
  [["--isolated", "--reset"], /--reset cannot be used with --isolated/],
  [["--seed"], /--seed/],
  [["extra"], /extra/],
])("refuses %j", (argv, message) => {
  expect(() => parseWorkspaceArguments(argv)).toThrow(WorkspaceUsageError);
  expect(() => parseWorkspaceArguments(argv)).toThrow(message);
});
