import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { expect, test } from "vitest";

import { watchBotsProblem } from "./bots-problem-watch.ts";

const broken = new DaemonRpcError(StatusCode.INTERNAL, "", "disk I/O error");
const drift = new DaemonRpcError(
  StatusCode.FAILED_PRECONDITION,
  DOMAIN_CODES.STORE_MIGRATION_DRIFT,
  "drift",
);

test("one failed try says nothing, the next one does, and an answer or a lost computer ends it", () => {
  const said: unknown[] = [];
  const watch = watchBotsProblem((problem) => said.push(problem));
  watch.onFailure(broken);
  expect(said).toEqual([]);
  watch.onFailure(broken);
  expect(said).toEqual(["failing"]);
  watch.onWorking();
  watch.onFailure(broken);
  expect(said).toEqual(["failing", undefined]);
  // Trying again cannot end this one, so it is said at once.
  watch.onFailure(drift);
  watch.onFailure(new TypeError("the link broke"));
  expect(said).toEqual(["failing", undefined, "needsFix", undefined]);
});
