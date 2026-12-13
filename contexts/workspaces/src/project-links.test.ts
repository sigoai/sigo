import { describe, expect, it } from "vitest";

import { findLinkedProject, projectLinkReference, type WorkspaceProject } from "./contract.ts";

const legacy = {
  id: "abcdef01-1234-4abc-8abc-123456789abc",
  shortId: "000000000001",
  name: "Payments v2",
};
const neighboring = {
  id: "abcdef01-1234-4abc-8abc-000000000000",
  shortId: "abcdef011234",
  name: "Quarterly refresh",
};

describe("Project links", () => {
  it("opens a legacy full UUID and canonicalizes with the stored short ID", () => {
    const found = findLinkedProject([neighboring, legacy], legacy.id);
    expect(found).toBe(legacy);
    expect(found && projectLinkReference(found)).toBe("payments-v2-000000000001");
  });

  it("keeps a UUID-shaped Project name distinct from an exact legacy link", () => {
    const project = { ...legacy, name: "12345678-1234-4234-8234" };
    const exact = { ...neighboring, id: "12345678-1234-4234-8234-000000000001" };
    const reference = projectLinkReference(project);
    expect(reference).toBe("project-12345678-1234-4234-8234-000000000001");
    expect(findLinkedProject([exact, project], reference)).toBe(project);
    expect(findLinkedProject([exact, project], exact.id)).toBe(exact);
    expect(findLinkedProject([project], exact.id)).toBeUndefined();
  });

  it("resolves only by short ID even when the name changes or the row is deleted", () => {
    const row = { ...legacy, deletedAt: 500 } satisfies Pick<
      WorkspaceProject,
      "id" | "shortId" | "name" | "deletedAt"
    >;
    expect(findLinkedProject([row], "old-project-name-000000000001")).toBe(row);
    expect(findLinkedProject([row], "payments-v2-abcdef011234")).toBeUndefined();
    expect(findLinkedProject([row], "Payments v2")).toBeUndefined();
  });
});
