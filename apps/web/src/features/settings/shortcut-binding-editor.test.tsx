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

test("the recorder's accessible name keeps the text it shows (WCAG 2.5.3)", () => {
  const stop = startShortcuts(undefined);
  try {
    render(<Editor />);
    const recorder = screen.getByRole("button", { name: "Record combination" });
    expect(recorder).toHaveTextContent("Record combination");
    fireEvent.click(recorder);
    expect(recorder).toHaveTextContent("Waiting for a combination...");
    expect(recorder).toHaveAccessibleName("Record combination: Waiting for a combination...");
  } finally {
    stop();
  }
});
