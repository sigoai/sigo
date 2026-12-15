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
  test("groups skills by source under the Skills head with its count and Import", () => {
    renderList();
    const section = screen.getByRole("region", { name: "Skills" });
    expect(within(section).getByRole("heading", { name: "Skills 5" })).toBeVisible();
    expect(section.textContent).toContain("Commands Iris can run. Type / to use one.");
    const captions = within(section)
      .getAllByRole("heading", { level: 4 })
      .map((heading) => heading.textContent);
    expect(captions).toEqual(["Official", "Custom", "Untrusted", "Repository"]);
    expect(within(section).getByRole("button", { name: "Import a skill" })).toHaveTextContent(
      "Import",
    );
  });

  test("the Switch sits beside the row link, never inside it, and toggles availability", async () => {
    const user = userEvent.setup();
    const { onToggle, onOpen } = renderList();
    const release = row("release-notes");
    const link = within(release).getByRole("button", { name: /^\/release-notes / });
    const toggle = within(release).getByRole("switch", {
      name: "/release-notes available to Iris",
    });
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

  test("an untrusted skill without your description shows Needs review instead of a Switch", () => {
    renderList();
    const untrusted = row("team-lint");
    expect(within(untrusted).queryByRole("switch")).toBeNull();
    expect(within(untrusted).getByText("Needs review")).toBeVisible();
    expect(untrusted.textContent).toContain("Imported 2m ago");
  });

  test("a disabled skill's name is muted, and Repository skills have no Switch", () => {
    renderList();
    expect(within(row("pr-acceptance")).getByText("/pr-acceptance")).toHaveClass("text-fg-muted");
    expect(within(row("issue-to-pr")).getByText("/issue-to-pr")).toHaveClass("text-fg");
    expect(
      within(row("pr-acceptance")).getByRole("switch", {
        name: "/pr-acceptance available to Iris",
      }),
    ).toHaveAttribute("aria-checked", "false");
    expect(within(row("repo-check")).queryByRole("switch")).toBeNull();
  });

  test("the Switch of the skill being saved is disabled", () => {
    renderList({ togglingRef: "official_issue_to_pr" });
    expect(within(row("issue-to-pr")).getByRole("switch")).toBeDisabled();
    expect(within(row("release-notes")).getByRole("switch")).toBeEnabled();
  });
});
