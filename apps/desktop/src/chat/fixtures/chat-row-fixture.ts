import type { ChatRowVm } from "../types.ts";

/** A finished message of the agent, with `partial` over it. */
export function makeRow(partial: Partial<ChatRowVm> & { id: string }): ChatRowVm {
  return {
    kind: "message",
    role: "assistant",
    title: "",
    what: "",
    text: "",
    output: "",
    file: null,
    diffPatch: null,
    diffAdded: 0,
    diffRemoved: 0,
    toolKind: null,
    status: "done",
    streaming: false,
    exitCode: null,
    durationMs: null,
    failedCount: 0,
    groupedTools: [],
    planTasks: [],
    ...partial,
  };
}
