import { describe, expect, it } from "vitest";

import {
  OPEN_PROJECT_COMMAND,
  OPEN_WORKSPACE_COMMAND,
  projectPaletteItems,
  workspacePaletteItems,
} from "./contract.ts";

const ARCHIVED = "7b0c1a52-0d0a-4c64-9a52-6f0cb1b6d001";
const PROJECT = "7b0c1a52-0d0a-4c64-9a52-6f0cb1b6d003";

describe("Workspace Palette items (SIGO-739)", () => {
  it("lists each Workspace by name with its key and the account's role", () => {
    const [item] = workspacePaletteItems([
      { id: "ws-pay", name: "Payments", key: "PAY", role: "guest" },
    ]);
    expect(item).toEqual({
      ref: { kind: "workspace", workspaceId: "ws-pay" },
      title: "Payments",
      subtitle: "PAY · Guest",
      searchTerms: ["PAY"],
      primaryCommand: OPEN_WORKSPACE_COMMAND,
      enterable: false,
    });
  });

  it("lists Projects with their Workspace and status", () => {
    const items = projectPaletteItems({
      workspaceId: "ws-pay",
      workspaceName: "Payments",
      projects: [
        {
          id: PROJECT,
          name: "Checkout v2",
          status: "in_progress",
          summary: "Refund flow",
          briefMarkdown: "Migration notes",
          deletedAt: null,
        },
        {
          id: ARCHIVED,
          name: "Archived",
          status: "planned",
          summary: "",
          briefMarkdown: "",
          deletedAt: 42,
        },
      ],
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual({
      ref: { kind: "project", workspaceId: "ws-pay", projectId: PROJECT },
      title: "Checkout v2",
      subtitle: "Payments · In progress",
      searchTerms: ["Refund flow", "Migration notes"],
      primaryCommand: OPEN_PROJECT_COMMAND,
      enterable: false,
    });
  });
});
