import { describe, expect, it } from "vitest";

import { paletteDestinations, type PaletteDestinationInput } from "./palette-destination.ts";

const space = { environmentId: "env-a", coreId: "c1", spaceId: "sp-1" };

const base: PaletteDestinationInput = {
  selectedBot: undefined,
  workspaces: {},
  workspaceList: [{ id: "ws-1" }, { id: "ws-2" }],
  taskReplica: {
    workspaceId: "ws-1",
    taskId: (key) => (key.toUpperCase() === "PAY-41" ? "task-41" : undefined),
  },
  space,
  settings: undefined,
  computerFilter: "all",
};

const main = (overrides: Partial<PaletteDestinationInput>) =>
  paletteDestinations({ ...base, ...overrides }).main;

describe("palette destinations (Recent)", () => {
  it("records the Space shown in the main area", () => {
    expect(main({})).toEqual({ kind: "space", ...space });
  });

  it("records a Bot page as the Bot", () => {
    expect(main({ selectedBot: { environmentId: "env-a", botId: "bot-1" } })).toEqual({
      kind: "bot",
      environmentId: "env-a",
      botId: "bot-1",
    });
  });

  it("records the shown Workspace and its Project, Document, or Task", () => {
    expect(main({ workspaces: { workspaces: "open" } })).toEqual({
      kind: "workspace",
      workspaceId: "ws-1",
    });
    expect(
      main({ workspaces: { workspaces: "ws-2", project: "11111111-1111-4111-8111-111111111111" } }),
    ).toEqual({
      kind: "project",
      workspaceId: "ws-2",
      projectId: "11111111-1111-4111-8111-111111111111",
    });
    expect(
      main({
        workspaces: { workspaces: "ws-2", document: "22222222-2222-7222-8222-222222222222" },
      }),
    ).toEqual({
      kind: "document",
      workspaceId: "ws-2",
      documentId: "22222222-2222-7222-8222-222222222222",
    });
    expect(main({ workspaces: { workspaces: "ws-1", task: "pay-41" } })).toEqual({
      kind: "task",
      workspaceId: "ws-1",
      taskId: "task-41",
    });
    expect(main({ workspaces: { workspaces: "ws-1", design: "d-1" } })).toBeUndefined();
  });

  it("records a canonical Project link under its stable replica identity", () => {
    const projectId = "11111111-1111-4111-8111-111111111111";
    const workspaces = { workspaces: "ws-2", project: "payments-111111111111" };
    expect(main({ workspaces })).toBeUndefined();
    expect(
      main({
        workspaces,
        projectReplica: { workspaceId: "ws-2", projectId: () => projectId },
      }),
    ).toEqual({ kind: "project", workspaceId: "ws-2", projectId });
  });

  it("records a canonical Document link under its stable replica identity", () => {
    const documentId = "22222222-2222-7222-8222-abcdef012345";
    const workspaces = { workspaces: "ws-2", document: "checkout-runbook-abcdef012345" };
    expect(main({ workspaces })).toBeUndefined();
    expect(
      main({
        workspaces,
        documentReplica: { workspaceId: "ws-2", documentId: () => documentId },
      }),
    ).toEqual({ kind: "document", workspaceId: "ws-2", documentId });
  });

  it("records a link-opened Task the replica lacks when the link names its id, and waits on an identifier", () => {
    expect(main({ workspaces: { workspaces: "ws-2", task: "0b4f2c1e-task" } })).toEqual({
      kind: "task",
      workspaceId: "ws-2",
      taskId: "0b4f2c1e-task",
    });
    // The replica belongs to another Workspace: its ids are not this Workspace's.
    expect(main({ workspaces: { workspaces: "ws-2", task: "PAY-41" } })).toBeUndefined();
  });

  it("names a requested Workspace while the list is uncached, never the first one", () => {
    expect(main({ workspaceList: undefined, workspaces: { workspaces: "ws-9" } })).toEqual({
      kind: "workspace",
      workspaceId: "ws-9",
    });
    expect(main({ workspaceList: undefined, workspaces: { workspaces: "open" } })).toBeUndefined();
  });

  it("keeps the Settings page and the filtered computer apart from the main area", () => {
    const shown = paletteDestinations({ ...base, settings: "keyboard", computerFilter: "env-b" });
    expect(shown.main).toEqual({ kind: "space", ...space });
    expect(shown.settings).toEqual({ kind: "settings-page", pageId: "keyboard" });
    expect(shown.computer).toEqual({ kind: "computer", environmentId: "env-b" });
    expect(paletteDestinations(base).computer).toBeUndefined();
  });
});
