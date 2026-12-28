import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";

import { SkillList } from "./bot-skill-rows.tsx";
import { FIXTURE_NOW, skillSummary } from "./skill-fixtures.ts";

function renderList(overrides: Partial<Parameters<typeof SkillList>[0]> = {}) {
  const props = {
    skills: [
      skillSummary("issue-to-pr", { id: "official_issue_to_pr", sourceKind: "official" }),
      skillSummary("pr-acceptance", {
        id: "official_pr_acceptance",
        sourceKind: "official",
        enabledForBot: false,
      }),
      skillSummary("release-notes"),
      skillSummary("team-lint", {
        sourceKind: "imported",
        trustStatus: "untrusted",
        tainted: true,
        userAuthoredDescription: false,
      }),
      skillSummary("repo-check", { sourceKind: "checkout", readOnly: true }),
    ],
    botName: "Iris",
    now: FIXTURE_NOW,
    onToggle: vi.fn(),
    onOpen: vi.fn(),
    onImport: vi.fn(),
    onBack: vi.fn(),
    ...overrides,
  };
  render(<SkillList {...props} />);
  return props;
}

function row(slug: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(
    `[data-slot="bot-skill-row"][data-skill-slug="${slug}"]`,
  );
  if (!element) throw new Error(`No row for /${slug}`);
  return element;
}

describe("SkillList (DeskBotMaterials view=list)", () => {
  test("lists what waits to be read first, then the skills by source", () => {
    const { onImport } = renderList();
    const section = screen.getByRole("region", { name: "Skills" });
    const slugs = [...section.querySelectorAll('[data-slot="bot-skill-row"]')].map((element) =>
      element.getAttribute("data-skill-slug"),
    );
    expect(slugs).toEqual([
      "team-lint",
      "issue-to-pr",
      "pr-acceptance",
      "release-notes",
      "repo-check",
    ]);
    screen.getByRole("button", { name: "Add a skill" }).click();
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  test("the Switch sits beside the row link, never inside it, and toggles availability", async () => {
    const user = userEvent.setup();
    const { onToggle, onOpen } = renderList();
    const release = row("release-notes");
    const link = within(release).getByRole("button");
    const toggle = within(release).getByRole("switch", { name: /: Iris uses it$/ });
    expect(link.contains(toggle)).toBe(false);
    expect(link.querySelector("button, [role=switch], a, input")).toBeNull();
    expect(toggle).toHaveAttribute("aria-checked", "true");

    await user.click(toggle);
    expect(onToggle).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "release-notes" }),
      false,
    );
    expect(onOpen).not.toHaveBeenCalled();

    await user.click(link);
    expect(onOpen).toHaveBeenCalledWith("release-notes");
  });

  test("an untrusted skill without your description says Review instead of a Switch", () => {
    renderList();
    const untrusted = row("team-lint");
    expect(within(untrusted).queryByRole("switch")).toBeNull();
    expect(within(untrusted).getByText("Review")).toBeVisible();
    expect(untrusted.textContent).toContain("Added 2m ago, not used yet");
  });

  test("a skill can be off, and one from the repository has no Switch", () => {
    renderList();
    expect(within(row("pr-acceptance")).getByRole("switch")).not.toBeChecked();
    expect(within(row("issue-to-pr")).getByRole("switch")).toBeChecked();
    expect(within(row("repo-check")).queryByRole("switch")).toBeNull();
    expect(within(row("repo-check")).getByText("From the repository")).toBeVisible();
  });

  test("the Switch of the skill being saved is disabled", () => {
    renderList({ togglingRef: "official_issue_to_pr" });
    expect(within(row("issue-to-pr")).getByRole("switch")).toBeDisabled();
    expect(within(row("release-notes")).getByRole("switch")).toBeEnabled();
  });
});
