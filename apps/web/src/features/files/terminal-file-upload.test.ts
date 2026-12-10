import { expect, test } from "vitest";

import { uploadFilesIntoTerminal, type TerminalUploadState } from "./terminal-file-upload.ts";

test("a lost terminal receipt prompts inspection without replaying a saved path", async () => {
  const states: TerminalUploadState[] = [];
  const attempted: string[] = [];
  const file = new File(["report"], "report.log");
  await uploadFilesIntoTerminal(
    [{ kind: "file", file }],
    "target",
    {
      signal: new AbortController().signal,
      getControlSnapshot: () => ({ owner: "self", epoch: 1 }),
      async upload() {
        return { result: "done", path: "/files/report.log" };
      },
      async insert(text) {
        attempted.push(text);
        return { status: "unknown" };
      },
      dispose() {},
    },
    (state) => states.push(state),
  );
  expect(attempted).toEqual(["/files/report.log "]);
  expect(states.at(-1)).toEqual({
    kind: "unknown",
    title: "Path may have been inserted",
    detail: "Check the terminal command line before trying again.",
  });
});
