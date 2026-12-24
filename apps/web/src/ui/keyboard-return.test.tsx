import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test } from "vitest";

import { AlertDialog, AlertDialogContent, AlertDialogTitle } from "./index.ts";
import { KeyboardReturn } from "./keyboard-return.tsx";

function Page({ to }: { to?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <input aria-label="Before" onKeyDown={() => setOpen(true)} />
      <input aria-label="Other" />
      {open && (
        <AlertDialog open onOpenChange={setOpen}>
          <AlertDialogContent aria-describedby={undefined}>
            <KeyboardReturn to={to} />
            <AlertDialogTitle>Question</AlertDialogTitle>
            <button type="button">Inside</button>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}

function openAndLeave() {
  const before = screen.getByRole("textbox", { name: "Before" });
  before.focus();
  fireEvent.keyDown(before, { key: "x" });
  const inside = screen.getByRole("button", { name: "Inside" });
  inside.focus();
  fireEvent.keyDown(inside, { key: "Escape" });
  expect(screen.queryByRole("alertdialog")).toBeNull();
}

test("a dialog gives the keyboard back in the same moment as it leaves", () => {
  render(<Page />);
  openAndLeave();
  expect(screen.getByRole("textbox", { name: "Before" })).toHaveFocus();
});

test("the one who opened it can choose where the keyboard goes", () => {
  render(<Page to={() => screen.getByLabelText("Other").focus()} />);
  openAndLeave();
  expect(screen.getByRole("textbox", { name: "Other" })).toHaveFocus();
});
