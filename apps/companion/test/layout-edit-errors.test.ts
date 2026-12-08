import { CoreSessions } from "@sigo/environment/server";
import { TerminalControl } from "@sigo/terminals/server";
import { expect, test } from "vitest";

import { handleWorkbenchApi, TerminalReruns } from "../src/workbench.ts";

// Layout write error codes (SIGO-97 review A6): unrecognized intent kinds (removed in SIGO-111: create-space / create-tab)
// return 400 unsupported_intent, distinct from malformed 400 invalid_request; both reject before touching core.

async function edit(intent: unknown) {
  const coreSessions = new CoreSessions(() => {
    throw new Error("这个测试不连 core。");
  });
  const options = {
    coreSessions,
    environmentId: "env-1",
    terminalControl: new TerminalControl(coreSessions, "env-1"),
    reruns: new TerminalReruns(coreSessions, "env-1"),
  };
  const response = await handleWorkbenchApi(
    {
      method: "POST",
      path: "/api/layout/edit",
      json: async () => ({ coreId: "core-1", version: 1, intent }),
    },
    options,
    {
      controlScopeId: "scope",
      mayControl: () => true,
      holder: () => ({ kind: "computer" }),
      active: () => true,
      authorize: () => undefined,
      watch: () => () => {},
    },
  );
  return { status: response.status, body: await response.json() };
}

test("已删除的 create-space / create-tab 与其他未知 intent：400 unsupported_intent", async () => {
  for (const intent of [
    { kind: "create-space", name: "新的", terminal: "t1" },
    { kind: "create-tab", spaceId: "sp-a", terminal: "t1" },
    { kind: "launch-rocket" },
  ])
    expect(await edit(intent)).toEqual({ status: 400, body: { error: "unsupported_intent" } });
});

test("认得的 intent 形状不对、或没有种类：400 invalid_request", async () => {
  for (const intent of [{ kind: "close-tab", spaceId: "sp-a" }, { spaceId: "sp-a" }, "close-tab"])
    expect(await edit(intent)).toEqual({ status: 400, body: { error: "invalid_request" } });
});
