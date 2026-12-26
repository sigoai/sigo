import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";

import { resolveSkillImport, SkillImportForm } from "./skill-import-form.tsx";

const WITH_NAME =
  "---\nname: team-lint\ndescription: Run the team lint rules\n---\n\n# Team lint\n";
const WITHOUT_NAME = "---\ndescription: Run the team lint rules\n---\n\n# Team lint\n";

describe("resolveSkillImport", () => {
  test("fills the command from the front matter until you type one", () => {
    expect(resolveSkillImport({ markdown: WITH_NAME, name: null, source: "" }, [])).toEqual({
      slug: "team-lint",
      error: undefined,
      ready: true,
    });
    expect(
      resolveSkillImport({ markdown: "---\nname: Team Lint!\n---\n", name: null, source: "" }, [])
        .slug,
    ).toBe("team-lint");
    expect(resolveSkillImport({ markdown: WITH_NAME, name: "lint", source: "" }, []).slug).toBe(
      "lint",
    );
  });

  test("puts every naming problem on Name and blocks the import", () => {
    const cases = [
      [{ markdown: WITHOUT_NAME, name: null }, [], "The file has no name. Write one here."],
      [
        { markdown: WITH_NAME, name: "issue-to-pr" },
        [],
        "Sigo has a skill named /issue-to-pr. Choose another name.",
      ],
      [
        { markdown: WITH_NAME, name: null },
        ["team-lint"],
        "You already have /team-lint. Choose another name.",
      ],
      [{ markdown: WITH_NAME, name: "-lint" }, [], "Use lowercase letters, numbers and hyphens."],
    ] as const;
    for (const [draft, existing, error] of cases) {
      const result = resolveSkillImport({ ...draft, source: "" }, existing);
      expect(result.error).toBe(error);
      expect(result.ready).toBe(false);
    }
    expect(resolveSkillImport({ markdown: "", name: null, source: "" }, [])).toEqual({
      slug: "",
      error: undefined,
      ready: false,
    });
  });
});

function Harness({
  initialMarkdown,
  onSubmit,
}: {
  initialMarkdown: string;
  onSubmit: (slug: string) => void;
}) {
  const [markdown, setMarkdown] = useState(initialMarkdown);
  const [name, setName] = useState<string | null>(null);
  const [source, setSource] = useState("");
  return (
    <SkillImportForm
      draft={{ markdown, name, source }}
      existingSlugs={[]}
      pending={false}
      onMarkdownChange={setMarkdown}
      onNameChange={setName}
      onSourceChange={setSource}
      onSubmit={onSubmit}
      onBack={vi.fn()}
    />
  );
}

describe("SkillImportForm (DeskBotMaterials view=import|importError)", () => {
  test("labels every field, fills Name from the front matter and adds it", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Harness initialMarkdown={WITH_NAME} onSubmit={onSubmit} />);
    expect(screen.getByLabelText("Skill file")).toHaveValue(WITH_NAME);
    expect(screen.getByLabelText("Name")).toHaveValue("team-lint");
    expect(screen.getByText("Type /team-lint in the conversation to use it.")).toBeVisible();
    expect(screen.getByLabelText("Source (optional)")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(onSubmit).toHaveBeenCalledWith("team-lint");
  });

  test("a SKILL.md without a name shows the error on Name and keeps Add off until you enter one", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Harness initialMarkdown={WITHOUT_NAME} onSubmit={onSubmit} />);
    const name = screen.getByLabelText("Name");
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("The file has no name. Write one here.");
    expect(alert).toHaveClass("text-danger");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name.getAttribute("aria-describedby")).toBe(alert.id);
    const add = screen.getByRole("button", { name: "Add" });
    expect(add).toBeDisabled();

    await user.type(name, "Team Lint");
    expect(name).toHaveValue("team-lint");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(add).toBeEnabled();
    await user.click(add);
    expect(onSubmit).toHaveBeenCalledWith("team-lint");
  });

  test("Add stays off while the file is empty", () => {
    render(<Harness initialMarkdown="" onSubmit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
