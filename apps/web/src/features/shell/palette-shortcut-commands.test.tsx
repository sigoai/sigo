import type { ShortcutId } from "@sigo/keymap";
import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { useShortcut } from "../keyboard/shortcuts.ts";
import { useShortcutPaletteItems } from "./palette-shortcut-commands.ts";

const IDS = ["new-tab", "close-pane", "toggle-scratch"] as const satisfies readonly ShortcutId[];

function Registration({ id }: { id: ShortcutId }) {
  useShortcut(id, () => undefined);
  return null;
}

function Offered({ focus }: { focus: HTMLElement }) {
  const items = useShortcutPaletteItems(focus);
  return <output>{items.map(({ primaryCommand }) => primaryCommand).join(" ")}</output>;
}

/** The Commands of a palette that was opened from this place. */
function offeredFrom(slot: string): string[] {
  const page = render(
    <>
      {IDS.map((id) => (
        <Registration key={id} id={id} />
      ))}
      <div data-slot={slot}>
        <button type="button">Focus</button>
      </div>
    </>,
  );
  const focus = screen.getByRole("button", { name: "Focus" });
  const palette = render(<Offered focus={focus} />);
  const offered = palette.getByRole("status").textContent.split(" ");
  palette.unmount();
  page.unmount();
  return IDS.filter((id) => offered.includes(id));
}

test("the palette offers tab and pane Commands only where their keys work too", () => {
  expect(offeredFrom("pane")).toEqual(["new-tab", "close-pane", "toggle-scratch"]);
  for (const slot of ["terminal-peek", "file-peek", "scratch-sheet"])
    expect(offeredFrom(slot)).toEqual(["toggle-scratch"]);
});
