import { render, screen, within } from "@testing-library/react";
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
      [
        { markdown: WITHOUT_NAME, name: null },
        [],
        "This SKILL.md has no name. Enter one to import it.",
      ],
      [
        { markdown: WITH_NAME, name: "issue-to-pr" },
        [],
        "An Official skill is named /issue-to-pr. Choose another name.",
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
      botName="Iris"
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
  test("labels every field, fills Name from the front matter and imports with it", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Harness initialMarkdown={WITH_NAME} onSubmit={onSubmit} />);
    expect(screen.getByRole("note").textContent).toBe(
      "Imported skills start untrusted. Iris won't list one until you review it and write its description.",
    );
    expect(screen.getByLabelText("SKILL.md")).toHaveValue(WITH_NAME);
    expect(screen.getByLabelText("Name")).toHaveValue("team-lint");
    expect(screen.getByText("Type /team-lint in the conversation to use it.")).toBeVisible();
    expect(screen.getByLabelText("Source (optional)")).toHaveValue("");
    await user.click(screen.getByRole("button", { name: "Import" }));
    expect(onSubmit).toHaveBeenCalledWith("team-lint");
  });

  test("a SKILL.md without a name shows the error on Name and keeps Import off until you enter one", async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<Harness initialMarkdown={WITHOUT_NAME} onSubmit={onSubmit} />);
    const name = screen.getByLabelText("Name");
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("This SKILL.md has no name. Enter one to import it.");
    expect(alert).toHaveClass("text-danger");
    expect(name).toHaveAttribute("aria-invalid", "true");
    expect(name.getAttribute("aria-describedby")).toBe(alert.id);
    const importButton = within(
      document.querySelector<HTMLElement>('[data-slot="bot-home-card-bar"]')!,
    ).getByRole("button", { name: "Import" });
    expect(importButton).toBeDisabled();

    await user.type(name, "Team Lint");
    expect(name).toHaveValue("team-lint");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(importButton).toBeEnabled();
    await user.click(importButton);
    expect(onSubmit).toHaveBeenCalledWith("team-lint");
  });

  test("Import stays off while SKILL.md is empty", () => {
    render(<Harness initialMarkdown="" onSubmit={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Import" })).toBeDisabled();
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
