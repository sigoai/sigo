import { describe, expect, it } from "vitest";

import {
  createJoinOrderPresencePalette,
  formatRelativeEditedTime,
  projectRemoteCollaborators,
} from "./document-presence.ts";

describe("Document presence palette and timestamps (Decision 0077)", () => {
  it("assigns line-presence-1..4 in join order and wraps after 4 collaborators", () => {
    const palette = createJoinOrderPresencePalette();
    const remotes = [
      { clientId: 1, user: { name: "Mei", accountId: "a1" }, cursor: null, raw: {} },
      { clientId: 2, user: { name: "Leen", accountId: "a2" }, cursor: null, raw: {} },
      { clientId: 3, user: { name: "Ada", accountId: "a3" }, cursor: null, raw: {} },
      { clientId: 4, user: { name: "Raj", accountId: "a4" }, cursor: null, raw: {} },
      { clientId: 5, user: { name: "Zio", accountId: "a5" }, cursor: null, raw: {} },
    ];
    const projected = projectRemoteCollaborators(remotes, palette, null);
    expect(projected.map((p) => [p.name, p.initial, p.color])).toEqual([
      ["Mei", "M", "var(--line-presence-1)"],
      ["Leen", "L", "var(--line-presence-2)"],
      ["Ada", "A", "var(--line-presence-3)"],
      ["Raj", "R", "var(--line-presence-4)"],
      ["Zio", "Z", "var(--line-presence-1)"],
    ]);
  });

  it("formats compact relative edit times", () => {
    const now = 1_765_700_000_000;
    expect(formatRelativeEditedTime(now - 20_000, now)).toBe("just now");
    expect(formatRelativeEditedTime(now - 5 * 60_000, now)).toBe("5m ago");
    expect(formatRelativeEditedTime(now - 2 * 3_600_000, now)).toBe("2h ago");
    expect(formatRelativeEditedTime(now - 3 * 86_400_000, now)).toBe("3d ago");
  });
});
