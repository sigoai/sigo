import { expect, test } from "vitest";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_AGENT_WRITE_TTL_MS,
  filesAgentWriteSchema,
  formatAgentWritingStatus,
  type FilesAgentWrite,
} from "./contract.ts";

test("validates watch.event frames carrying agentWrites and formats status copy", () => {
  expect(FILES_AGENT_WRITE_TTL_MS).toBe(4_000);
  expect(formatAgentWritingStatus("claude")).toBe("claude is writing this file");
  expect(formatAgentWritingStatus(null)).toBe("An agent is writing this file");
  expect(formatAgentWritingStatus(undefined)).toBe("An agent is writing this file");

  const write: FilesAgentWrite = {
    path: "apps/web/src/app.tsx",
    agentName: "claude",
    updatedAt: 1_700_000_000_000,
    expiresAt: 1_700_000_004_000,
  };
  expect(filesAgentWriteSchema.parse(write)).toEqual(write);

  const frame = encodeFilesFrame({
    id: 7,
    op: "watch.event",
    root: "root-1",
    seq: 2,
    dirs: ["apps/web/src"],
    files: [{ path: "apps/web/src/app.tsx", kind: "update" }],
    gitMetaChanged: false,
    changesChanged: true,
    agentWrites: [write],
  });
  const decoded = decodeFilesFrame(frame, "down");
  expect(decoded.header).toMatchObject({
    op: "watch.event",
    agentWrites: [write],
  });
});
