import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

import { describe, expect, it } from "vitest";

import { exitCodes } from "../src/codes.ts";
import { readReferenceContext, requireReference } from "../src/reference-command.ts";
import { resolveReference } from "../src/reference.ts";
import { parseTaskReference, preferredWorkspace } from "../src/workspace-reference.ts";

const catalog = [
  {
    id: "comp-51f4",
    name: "Studio",
    targets: [
      {
        id: "core-1",
        socketPath: "/run/herdr/current.sock",
        spaces: [
          {
            id: "space-37e2",
            name: "Sigo",
            checkoutDirectory: "/repo/sigo",
            tabs: [
              {
                id: "tab-a30e",
                name: "Work",
                panes: [{ id: "pane-26d1", name: "Codex", terminalAddress: "t7" }],
              },
            ],
          },
        ],
      },
      {
        id: "core-2",
        name: "Build host",
        spaces: [
          {
            id: "space-8625",
            name: "Sigo",
            tabs: [
              {
                id: "tab-c983",
                name: "Work",
                panes: [{ id: "pane-707d", name: "Claude", terminalAddress: "t7" }],
              },
            ],
          },
        ],
      },
    ],
  },
] as const;

describe("CLI resource references", () => {
  it("resolves a full reference using a Machine target and short IDs", () => {
    expect(
      resolveReference({ catalog, kind: "pane", selector: "comp-51:Build/Sig/Work.pane-707" }),
    ).toMatchObject({
      kind: "resolved",
      location: {
        computerId: "comp-51f4",
        targetId: "core-2",
        spaceId: "space-8625",
        tabId: "tab-c983",
        paneId: "pane-707d",
        terminalAddress: "t7",
      },
    });
  });
});

const insidePane = {
  pane: { socketPath: "/run/herdr/current.sock", terminalAddress: "t7" },
};

it("uses the current pane only on a matching local core", () => {
  expect(resolveReference({ catalog, kind: "pane", context: insidePane })).toMatchObject({
    kind: "resolved",
    location: { paneId: "pane-26d1" },
  });
  expect(
    resolveReference({ catalog, kind: "pane", selector: "W.", context: insidePane }),
  ).toMatchObject({ kind: "resolved", location: { paneId: "pane-26d1" } });
  expect(
    resolveReference({
      catalog,
      kind: "pane",
      context: { pane: { ...insidePane.pane, socketPath: "/run/herdr/other.sock" } },
    }),
  ).toMatchObject({ kind: "missing" });
});

it("infers Space from the exact checkout and permits explicit ancestors to override context", () => {
  expect(
    resolveReference({
      catalog,
      kind: "space",
      context: { checkoutDirectory: "/repo/sigo" },
    }),
  ).toMatchObject({
    kind: "resolved",
    location: { spaceId: "space-37e2" },
  });
  expect(
    resolveReference({
      catalog,
      kind: "pane",
      selector: "Studio:Build//.t7",
      context: insidePane,
    }),
  ).toMatchObject({
    kind: "resolved",
    location: { paneId: "pane-707d" },
  });
  expect(
    resolveReference({
      catalog,
      kind: "space",
      context: { checkoutDirectory: "/repo/sigo-new" },
    }),
  ).toMatchObject({ kind: "missing" });
});

it("lists all matches in stable order for an ambiguous Computer prefix", () => {
  const result = resolveReference({
    catalog: [...catalog, { id: "comp-1708", name: "Study", targets: [] }],
    kind: "computer",
    selector: "stud",
  });
  expect(result).toMatchObject({
    kind: "ambiguous",
    candidates: [
      { selector: "comp-1708", label: "Study" },
      { selector: "comp-51f4", label: "Studio" },
    ],
  });
});

it("rejects an ambiguous Computer prefix even when only one has the requested pane", () => {
  const result = resolveReference({
    catalog: [...catalog, { id: "comp-1708", name: "Study", targets: [] }],
    kind: "pane",
    selector: "stud/Sig/Work.Codex",
  });
  expect(result).toMatchObject({
    kind: "ambiguous",
    candidates: [
      { selector: "comp-1708", label: "Study" },
      { selector: "comp-51f4", label: "Studio" },
    ],
  });
});

it("uses the Git checkout root from a subdirectory and reads the standard herdr pane hints", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "sigo-reference-")));
  try {
    execFileSync("git", ["init", "--quiet", "--", root]);
    const cwd = join(root, "src");
    await mkdir(cwd);
    const context = await readReferenceContext(cwd, {
      HC_TERMINAL_SOCKET: "/run/herdr/current.sock",
      HC_TERMINAL_ID: "t7",
    });
    expect(context).toEqual({ ...insidePane, checkoutDirectory: root });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("returns the usage exit code and candidates for ambiguous references", async () => {
  await expect(
    requireReference({
      catalog: [...catalog, { id: "comp-1708", name: "Study", targets: [] }],
      kind: "computer",
      command: "sigo computer view",
      selector: "stud",
    }),
  ).rejects.toMatchObject({
    error: {
      code: "usage",
      message: expect.stringContaining("comp-1708 (Study)\n  comp-51f4 (Studio)"),
      next: expect.stringContaining("sigo computer view"),
    },
  });
  expect(exitCodes.usage).toBe(2);
});

it("fails with usage guidance when stdin is piped and a reference is missing", async () => {
  await expect(
    requireReference({
      catalog,
      kind: "pane",
      command: "sigo terminal view",
      streams: {
        stdin: Object.assign(new PassThrough(), { isTTY: false }),
        stderr: Object.assign(new PassThrough(), { isTTY: true }),
      },
    }),
  ).rejects.toMatchObject({
    error: {
      code: "usage",
      message: expect.stringContaining("Specify a pane"),
      next: expect.stringContaining("computer[:target]/space/tab.pane"),
    },
  });
});

it("uses a Workspace key and positive safe number to address a Task", () => {
  expect(parseTaskReference("sigo-27")).toEqual({ workspaceKey: "SIGO", number: 27 });
  expect(parseTaskReference("SIGO-0")).toBeUndefined();
  expect(parseTaskReference("SIGO-9007199254740992")).toBeUndefined();
  expect(parseTaskReference("SIGO-1-extra")).toBeUndefined();
});

it("applies flag, environment, and stored workspace precedence", () => {
  expect(preferredWorkspace({ flag: "FLAG", environment: "ENV", stored: "STORED" })).toBe("FLAG");
  expect(preferredWorkspace({ environment: "ENV", stored: "STORED" })).toBe("ENV");
  expect(preferredWorkspace({ stored: "STORED" })).toBe("STORED");
});

it("offers a fuzzy picker for an omitted reference on a TTY", async () => {
  const stdin = Object.assign(new PassThrough(), {
    isTTY: true,
    setRawMode() {
      return this;
    },
  });
  const stderr = Object.assign(new PassThrough(), { isTTY: true });
  let transcript = "";
  stderr.on("data", (chunk: Buffer) => {
    transcript += chunk.toString();
  });
  const selection = requireReference({
    catalog: [...catalog, { id: "comp-1708", name: "Study", targets: [] }],
    kind: "computer",
    command: "sigo computer view",
    streams: { stdin, stderr },
  });
  await expect.poll(() => transcript).toContain("Select a Computer");
  stdin.write("sto\r");
  await expect(selection).resolves.toEqual({ computerId: "comp-51f4" });
});

it("accepts escaped delimiters in names and shows unknown references as usage errors", async () => {
  expect(
    resolveReference({
      catalog: [{ id: "comp-1826", name: "Main:office", targets: [] }],
      kind: "computer",
      selector: "Main%3Aoffice",
    }),
  ).toEqual({ kind: "resolved", location: { computerId: "comp-1826" } });
  await expect(
    requireReference({
      catalog,
      kind: "pane",
      command: "sigo terminal view",
      selector: "Studio//Work.missing",
    }),
  ).rejects.toMatchObject({
    error: { code: "usage", message: 'No pane matches "missing".' },
  });
  expect(resolveReference({ catalog, kind: "pane", selector: "Work..pane" })).toEqual({
    kind: "invalid",
  });
});
