import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";

import type {
  GuardedPasteResult,
  TerminalControlSnapshot,
} from "../workbench/terminal-session-types.ts";
import { uploadFilesIntoTerminal, type TerminalUploadState } from "./terminal-file-upload.ts";
import { useTerminalFileUpload } from "./use-terminal-file-upload.ts";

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

test("keeps the pending file insertion and reports its uncertain outcome after another drop", async () => {
  const { result } = renderHook(() => useTerminalFileUpload());
  let settle: ((result: GuardedPasteResult) => void) | undefined;
  const receipt = new Promise<GuardedPasteResult>((resolve) => {
    settle = resolve;
  });
  const inserted: string[] = [];
  const control = { owner: "self", epoch: 1 } as const;
  const target = {
    getControlSnapshot: () => control,
    bindFileUpload: (_expected: TerminalControlSnapshot, signal: AbortSignal) => ({
      signal,
      getControlSnapshot: () => control,
      upload: async (file: File) => ({ result: "done", path: `/files/${file.name}` }) as const,
      insert(text: string) {
        inserted.push(text);
        return receipt;
      },
      dispose() {},
    }),
  };
  const drop = (name: string) =>
    act(() =>
      result.current.start(
        [{ kind: "file", file: new File(["a"], name) }],
        target,
        control,
        "target",
      ),
    );
  drop("first.log");
  await waitFor(() => expect(result.current.state?.kind).toBe("inserting"));
  drop("second.log");
  await act(async () => settle?.({ status: "unknown" }));
  expect(inserted).toEqual(["/files/first.log "]);
  expect(result.current.state?.title).toBe("Path may have been inserted");
});

test("rejects a control character anywhere in a file drop before uploading any file", async () => {
  const operations: string[] = [];
  const states: TerminalUploadState[] = [];
  await uploadFilesIntoTerminal(
    [
      { kind: "file", file: new File(["first"], "first.log") },
      { kind: "file", file: new File(["second"], "bad\nname.log") },
    ],
    "target",
    {
      signal: new AbortController().signal,
      getControlSnapshot: () => ({ owner: "self", epoch: 1 }),
      async upload(file) {
        operations.push(file.name);
        return { result: "done", path: "/files/first.log" };
      },
      async insert(text) {
        operations.push(text);
        return { status: "sent" };
      },
      dispose() {},
    },
    (state) => states.push(state),
  );
  expect(operations).toEqual([]);
  expect(states.at(-1)?.title).toBe("File drop unavailable");
});
