import type { BotAttachment, LocalTask } from "@sigo/bots/contract";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { downloadFile } from "../../ui/lib/download-file.ts";
import { HomePanel } from "./testing/home-panel.tsx";
import { homeTasks } from "./testing/home-tasks.ts";
import { iris } from "./testing/iris.ts";

vi.mock(import("../../ui/lib/download-file.ts"), () => ({ downloadFile: vi.fn() }));
vi.mock("../environment/use-open-terminal-pane.ts", () => ({
  useOpenTerminalPane: () => () => undefined,
}));

const BYTES = new Uint8Array([1, 2, 3]);

const file = (id: string, name: string, bytes: BotAttachment["bytes"]): BotAttachment => ({
  id,
  name,
  mediaType: "text/csv",
  size: 1_258_291,
  kind: { type: "file" },
  bytes,
  quoted: false,
});
const shot: BotAttachment = {
  ...file("shot", "pay.png", { state: "kept" }),
  mediaType: "image/png",
  size: 421_888,
  kind: { type: "image", width: 1440, height: 900 },
};
const task = (attachments?: LocalTask["attachments"]): LocalTask => ({
  id: "t1",
  botId: iris.id,
  title: "Fix the pay button",
  description: "",
  checklist: [],
  requirementsVersion: 1,
  state: "working",
  attempts: [
    { id: "a1", state: "queued", origin: "dispatched", requirementsVersion: 1, createdAt: 1000 },
  ],
  revisions: [],
  openDecisions: [],
  keptWorktrees: [],
  agentRequests: [],
  ...(attachments && { attachments }),
});

function show(attachments: LocalTask["attachments"], live = true) {
  const reply = vi.fn((_call: { readonly input: unknown }): unknown => ({
    data: BYTES,
    mediaType: "image/png",
  }));
  const tasks = homeTasks([task(attachments)], reply);
  render(
    <HomePanel
      first={{ page: "task", taskId: "t1" }}
      tasks={{ ...tasks, place: { ...tasks.place, live } }}
    />,
  );
  return reply;
}

const from = (attachment: BotAttachment, conversationId = "group_1") => ({
  conversationId,
  attachment,
});

test("a Task lists its files in order, only for the owner, and a press saves one", async () => {
  const reply = show([from(file("log", "log.csv", { state: "kept" })), from(shot, "conv_main")]);
  const files = within(screen.getByRole("region", { name: "Files, only you see them" }));
  expect(files.getByText("Only you")).toBeVisible();
  expect(files.getAllByRole("button").map((row) => row.title)).toEqual(["log.csv", "pay.png"]);
  // A picture is a row here too, and nothing is read before a press.
  expect(files.queryByRole("img")).toBeNull();
  const reads = () =>
    reply.mock.calls.filter(([{ input }]) => JSON.stringify(input).includes("shot"));
  expect(reads()).toEqual([]);
  fireEvent.click(files.getByRole("button", { name: "Save pay.png, 412 KB" }));
  await waitFor(() => expect(downloadFile).toHaveBeenCalledOnce());
  expect(downloadFile).toHaveBeenCalledWith(BYTES, "pay.png", "application/octet-stream");
  // From the conversation it came with, not from the one of the owner.
  expect(JSON.stringify(reads()[0]?.[0].input)).toContain("conv_main");
});

test("a Task that waits for a file says so, and the row says from where", () => {
  show([
    from(
      file("log", "log.csv", {
        state: "awaited",
        environmentId: "env_old",
        computerName: "MacBook Pro",
      }),
    ),
    from({ ...shot, bytes: { state: "removed", reason: "by_owner" } }),
  ]);
  expect(screen.getByText("Waits for \u2068log.csv\u2069")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "log.csv. On its way from MacBook Pro" }),
  ).toBeDisabled();
  expect(screen.getByRole("button", { name: "pay.png. Removed by you" })).toBeDisabled();
});

test("offline the names stay and nothing can be saved", () => {
  show([from(shot)], false);
  expect(screen.getByTitle("pay.png")).toBeDisabled();
});

test("a Task without files has no list", () => {
  show(undefined);
  expect(screen.queryByText("Only you")).toBeNull();
  expect(screen.getByText("Starts next")).toBeVisible();
});
