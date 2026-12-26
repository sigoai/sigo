import type { CascadeRevocationPreview, SkillDetail } from "@sigo/skills/contract";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";

import { forgetBotWorkOf } from "../bots/bot-drafts.ts";
import { SkillDetailSurface } from "./skill-detail-surface.tsx";
import { SkillDetailView } from "./skill-detail-view.tsx";
import { FIXTURE_NOW, skillDetail, skillVersion } from "./skill-fixtures.ts";

const api = vi.hoisted(() => ({
  detail: undefined as SkillDetail | undefined,
  mutations: {} as Record<string, { mutate: ReturnType<typeof vi.fn>; isPending: boolean }>,
}));

vi.mock("../../ui/lib/clock.tsx", () => ({ useNow: () => FIXTURE_NOW }));
vi.mock("./skills-api.ts", () => ({
  useSkillDetail: () => ({ data: api.detail && { skill: api.detail }, isError: false }),
  useBotSkills: () => api.mutations,
}));

afterEach(() => {
  forgetBotWorkOf(undefined);
  api.detail = undefined;
  api.mutations = {};
});

const custom = skillDetail("release-notes", {
  name: "Release notes",
  description: "Draft release notes from merged PRs.",
  activeVersionId: "skill_release-notes_v3",
  activeVersionNumber: 3,
  versions: [1, 2, 3].map((n) => skillVersion("skill_release-notes", n)),
  references: [{ path: "template.md", content: "x".repeat(1229) }],
});

const untrusted = skillDetail("team-lint", {
  name: "Team lint",
  description: "Run the team lint rules",
  sourceKind: "imported",
  trustStatus: "untrusted",
  tainted: true,
  taintSource: "import:github.com/zio-labs/skills",
  userAuthoredDescription: false,
  activeVersionId: "skill_team-lint_v1",
  versions: [skillVersion("skill_team-lint", 1, { createdBy: "import", tainted: true })],
});

const official = skillDetail("issue-to-pr", {
  name: "Issue -> PR",
  sourceKind: "official",
  officialVersion: "1.4.0",
  readOnly: true,
  skillMarkdown: "---\nname: Issue -> PR\ndescription: d\n---\n\n# Issue -> PR\n\n1. Read it.\n",
});

function renderSurface(detail: SkillDetail) {
  const handlers = {
    onBack: vi.fn(),
    onSave: vi.fn(),
    onFork: vi.fn(),
    onExport: vi.fn(),
    onRequestRevoke: vi.fn(),
    onRestore: vi.fn(),
  };
  const { unmount } = render(
    <SkillDetailSurface
      bot={{ environmentId: "env_1", botId: "bot_1" }}
      detail={detail}
      botName="Iris"
      now={FIXTURE_NOW}
      saving={false}
      busy={false}
      {...handlers}
    />,
  );
  return { ...handlers, unmount };
}

describe("SkillDetailSurface (DeskBotMaterials view=skill|skillOfficial|skillUntrusted)", () => {
  test("Save comes with the first change, and saves the trimmed draft", async () => {
    const user = userEvent.setup();
    const { onSave } = renderSurface(custom);
    expect(screen.getByRole("heading", { name: "Release notes" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();

    const name = screen.getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "  Notes  ");
    expect(screen.getByText("Unsaved")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(onSave).toHaveBeenCalledWith({
      name: "Notes",
      description: "Draft release notes from merged PRs.",
      body: "# release-notes\n\n1. Do it.",
    });
  });

  test("lists reference files with their size and versions newest first with Restore on older ones", async () => {
    const user = userEvent.setup();
    const { onRestore } = renderSurface(custom);
    expect(screen.getByRole("region", { name: "Files" }).textContent).toContain(
      "template.md1.2 KB",
    );
    const versions = screen.getByRole("region", { name: "Versions" });
    const titles = within(versions)
      .getAllByText(/^Version \d$/)
      .map((element) => element.textContent);
    expect(titles).toEqual(["Version 3", "Version 2", "Version 1"]);
    expect(within(versions).getByText("Current")).toBeVisible();
    expect(within(versions).queryByRole("button", { name: "Restore Version 3" })).toBeNull();
    await user.click(within(versions).getByRole("button", { name: "Restore Version 2" }));
    expect(onRestore).toHaveBeenCalledWith(expect.objectContaining({ versionNumber: 2 }));
  });

  test("Back with unsaved changes asks before discarding them", async () => {
    const user = userEvent.setup();
    const { onBack } = renderSurface(custom);
    await user.type(screen.getByLabelText("Steps"), "\n2. More.");
    await user.click(screen.getByRole("button", { name: "Back to Materials" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Discard changes to Release notes?",
    });
    expect(onBack).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Discard" }));
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("Unsaved")).toBeNull();
  });

  test("a change is still there after another tab or Bot was in front, until a newer version", async () => {
    const user = userEvent.setup();
    const first = renderSurface(custom);
    await user.type(screen.getByLabelText("Name"), " again");
    first.unmount();

    const second = renderSurface(custom);
    expect(screen.getByLabelText("Name")).toHaveValue("Release notes again");
    expect(screen.getByText("Unsaved")).toBeVisible();
    second.unmount();

    renderSurface({ ...custom, activeVersionNumber: 4 });
    expect(screen.getByLabelText("Name")).toHaveValue("Release notes");
  });

  test("a skill from a file is read first: its description waits for your own words", async () => {
    const user = userEvent.setup();
    const { onSave, onRequestRevoke } = renderSurface(untrusted);
    expect(screen.getByRole("note").textContent).toBe(
      "Read this before Iris uses itYou added it from github.com/zio-labs/skills. A skill can make Iris run commands.",
    );
    const description = screen.getByLabelText("What it does, and when to use it");
    expect(description).toHaveValue("");
    expect(screen.getByText(/^Write it in your own words\./)).toBeVisible();
    const save = screen.getByRole("button", { name: "Let Iris use it" });
    expect(save).toBeDisabled();

    await user.type(description, "   ");
    expect(save).toBeDisabled();
    await user.type(description, "Fix lint in changed packages");
    expect(save).toBeEnabled();
    await user.click(save);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Fix lint in changed packages" }),
    );

    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(onRequestRevoke).toHaveBeenCalledTimes(1);
  });

  test("a skill from Sigo is only read, and can be copied", async () => {
    const user = userEvent.setup();
    const { onFork } = renderSurface(official);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByText("From Sigo, version 1.4.0. It updates by itself.")).toBeVisible();
    expect(screen.getByText("# Issue -> PR", { exact: false })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Make my own copy" }));
    expect(onFork).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "More for Issue -> PR" }));
    expect(screen.getByRole("menuitem", { name: "Export SKILL.md" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Remove…" })).toBeNull();
  });
});

describe("SkillDetailView", () => {
  function mutation(
    onCall?: (input: unknown, options: { onSuccess?: (res: never) => void }) => void,
  ) {
    return {
      isPending: false,
      mutate: vi.fn((input: unknown, options: { onSuccess?: (res: never) => void }) =>
        onCall?.(input, options),
      ),
    };
  }

  test("Remove names the skills that it changes before it does", async () => {
    const user = userEvent.setup();
    const preview: CascadeRevocationPreview = {
      rootSkillId: untrusted.id,
      rootSlug: "team-lint",
      affectedSkills: [
        {
          skillId: untrusted.id,
          slug: "team-lint",
          name: "Team lint",
          currentVersionId: "v1",
          currentVersionNumber: 1,
          action: "disable",
          depth: 0,
        },
        {
          skillId: "skill_derived",
          slug: "derived-rule",
          name: "Derived",
          currentVersionId: "v3",
          currentVersionNumber: 3,
          action: "revert",
          revertToVersionNumber: 2,
          depth: 1,
        },
      ],
      totalAffected: 2,
    };
    api.detail = untrusted;
    api.mutations = {
      saveSkill: mutation(),
      forkOfficial: mutation(),
      exportSkill: mutation(),
      previewRevocation: mutation((_input, options) => options.onSuccess?.({ preview } as never)),
      executeRevocation: mutation((_input, options) =>
        options.onSuccess?.({ result: { affectedSkills: preview.affectedSkills } } as never),
      ),
    };
    const onBack = vi.fn();
    render(
      <SkillDetailView
        environmentId="env_local"
        botId="bot_iris"
        botName="Iris"
        slug="team-lint"
        onBack={onBack}
        onOpenSkill={vi.fn()}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Remove" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Remove /team-lint?" });
    expect(dialog.textContent).toContain("Iris stops using it.");
    expect(dialog.textContent).toContain("/derived-ruleBack to version 2");
    expect(dialog.textContent).toContain("/team-lintTurns off");
    expect(api.mutations["executeRevocation"]?.mutate).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(api.mutations["executeRevocation"]?.mutate).toHaveBeenCalledWith(
      expect.objectContaining({ skillId: untrusted.id }),
      expect.anything(),
    );
    await waitFor(() => expect(onBack).toHaveBeenCalledTimes(1));
  });

  test("Restore saves the older version's content as a new version", async () => {
    const user = userEvent.setup();
    api.detail = custom;
    api.mutations = {
      saveSkill: mutation(),
      forkOfficial: mutation(),
      exportSkill: mutation(),
      previewRevocation: mutation(),
      executeRevocation: mutation(),
    };
    render(
      <SkillDetailView
        environmentId="env_local"
        botId="bot_iris"
        botName="Iris"
        slug="release-notes"
        onBack={vi.fn()}
        onOpenSkill={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Restore Version 1" }));
    expect(api.mutations["saveSkill"]?.mutate).toHaveBeenCalledWith(
      {
        slug: "release-notes",
        name: "Version 1 name",
        description: "Version 1 description",
        body: "# Body 1",
        references: [],
        userAuthoredDescription: true,
      },
      expect.anything(),
    );
  });
});
