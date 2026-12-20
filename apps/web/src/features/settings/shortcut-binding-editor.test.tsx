import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { startShortcuts, useShortcutConfiguration } from "../workbench/shortcuts.ts";
import { ShortcutBindingEditor } from "./shortcut-binding-editor.tsx";

function Editor() {
  const configuration = useShortcutConfiguration();
  return (
    <ShortcutBindingEditor
      action="toggle-sidebar"
      label="Collapse sidebar"
      scopes={["workbench"]}
      configuration={configuration}
      onDone={() => {}}
    />
  );
}

test("opens recording, with the recorder focused, and its name keeps the text it shows (WCAG 2.5.3)", () => {
  const stop = startShortcuts(undefined);
  try {
    render(<Editor />);
    // The editor opens from a click on the row's key, so it is already waiting for the new one.
    const recorder = screen.getByRole("button", {
      name: "Record combination: Waiting for a combination…",
    });
    expect(recorder).toHaveFocus();
    expect(recorder).toHaveAttribute("aria-pressed", "true");
    expect(recorder).toHaveTextContent("Waiting for a combination…");
    fireEvent.click(recorder);
    expect(recorder).toHaveTextContent("Record combination");
    expect(recorder).toHaveAccessibleName("Record combination");
  } finally {
    stop();
  }
});
