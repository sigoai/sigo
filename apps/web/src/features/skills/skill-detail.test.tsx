import type { CascadeRevocationPreview, SkillDetail } from "@sigo/skills/contract";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, test, vi } from "vitest";

import { SkillDetailSurface } from "./skill-detail-surface.tsx";
import { SkillDetailView } from "./skill-detail-view.tsx";
import { FIXTURE_NOW, skillDetail, skillVersion } from "./skill-fixtures.ts";

const api = vi.hoisted(() => ({
  detail: undefined as SkillDetail | undefined,
  mutations: {} as Record<string, { mutate: ReturnType<typeof vi.fn>; isPending: boolean }>,
}));

vi.mock("../workbench/use-now.ts", () => ({ useNow: () => FIXTURE_NOW }));
vi.mock("./skills-api.ts", () => ({
  useSkillDetail: () => ({ data: api.detail && { skill: api.detail }, isError: false }),
  useBotSkills: () => api.mutations,
}));

afterEach(() => {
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
  render(
    <SkillDetailSurface
      detail={detail}
      botName="Iris"
      now={FIXTURE_NOW}
      saving={false}
      busy={false}
      {...handlers}
    />,
  );
  return handlers;
}

describe("SkillDetailSurface (DeskBotMaterials view=skill|skillOfficial|skillUntrusted)", () => {
  test("Save stays disabled until a field changes, then saves the trimmed draft", async () => {
    const user = userEvent.setup();
    const { onSave } = renderSurface(custom);
    expect(screen.getByRole("heading", { name: "/release-notes" })).toBeVisible();
    expect(screen.getByText("Custom · version 3 · you edited 3d ago")).toBeVisible();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    const name = screen.getByLabelText("Name");
    await user.clear(name);
    await user.type(name, "  Notes  ");
    expect(save).toBeEnabled();
    await user.click(save);
    expect(onSave).toHaveBeenCalledWith({
      name: "Notes",
      description: "Draft release notes from merged PRs.",
      body: "# release-notes\n\n1. Do it.",
    });
  });

  test("lists reference files with their size and versions newest first with Restore on older ones", async () => {
    const user = userEvent.setup();
    const { onRestore } = renderSurface(custom);
    expect(screen.getByRole("region", { name: "Reference files" }).textContent).toContain(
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
    await user.type(screen.getByLabelText("Instructions"), "\n2. More.");
    await user.click(screen.getByRole("button", { name: "Back to Materials" }));
    const dialog = await screen.findByRole("alertdialog", {
      name: "Discard changes to /release-notes?",
    });
    expect(onBack).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole("button", { name: "Discard" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  test("an untrusted skill's Description starts empty and Save waits for your own words", async () => {
    const user = userEvent.setup();
    const { onSave, onRequestRevoke } = renderSurface(untrusted);
    expect(screen.getByRole("note").textContent).toBe(
      "Imported from github.com/zio-labs/skills. Iris won't list it until you write its description.",
    );
    const description = screen.getByLabelText("Description");
    expect(description).toHaveValue("");
    expect(screen.getByText(/^Write it in your own words\./)).toBeVisible();
    const save = screen.getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();

    await user.type(description, "   ");
    expect(save).toBeDisabled();
    await user.type(description, "Fix lint in changed packages");
    expect(save).toBeEnabled();
    await user.click(save);
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ description: "Fix lint in changed packages" }),
    );

    await user.click(screen.getByRole("button", { name: "More actions for /team-lint" }));
    await user.click(screen.getByRole("menuitem", { name: "Revoke…" }));
    expect(onRequestRevoke).toHaveBeenCalledTimes(1);
  });

  test("an Official skill is read-only and leads with Fork to edit", async () => {
    const user = userEvent.setup();
    const { onFork } = renderSurface(official);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
    expect(screen.getByText("Updates with Sigo. Fork to edit your own copy.")).toBeVisible();
    expect(screen.getByText("# Issue -> PR", { exact: false })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Fork to edit" }));
    expect(onFork).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "More actions for /issue-to-pr" }));
    expect(screen.getByRole("menuitem", { name: "Export SKILL.md" })).toBeVisible();
    expect(screen.queryByRole("menuitem", { name: "Revoke…" })).toBeNull();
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

  test("Revoke… confirms with the affected skills before revoking", async () => {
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

    await user.click(screen.getByRole("button", { name: "More actions for /team-lint" }));
    await user.click(screen.getByRole("menuitem", { name: "Revoke…" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Revoke /team-lint?" });
    expect(dialog.textContent).toContain("Iris stops using it.");
    expect(dialog.textContent).toContain("/derived-ruleBack to version 2");
    expect(dialog.textContent).toContain("/team-lintTurns off");
    expect(api.mutations["executeRevocation"]?.mutate).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole("button", { name: "Revoke" }));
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
