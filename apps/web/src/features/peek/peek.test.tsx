import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";

import { PeekSheet } from "./peek-sheet.tsx";
import { PeekProvider, usePeek, type PeekTarget } from "./peek-slot.tsx";

const file: PeekTarget = {
  kind: "file",
  reference: { environmentId: "e", coreId: "c", path: "/repo/a.ts" },
};
const terminal: PeekTarget = {
  kind: "terminal",
  reference: { environmentId: "e", coreId: "c", terminalId: "t1" },
};

function Sheet({ escapeCloses }: { escapeCloses: boolean }) {
  const { target } = usePeek();
  if (!target) return null;
  return (
    <PeekSheet
      key={target.kind}
      slot={target.kind === "file" ? "file-peek" : "terminal-peek"}
      label={`${target.kind} peek`}
      width={target.kind === "file" ? "page" : "fill"}
      escapeCloses={escapeCloses}
      header={<button type="button">In the header</button>}
    >
      <input aria-label="Body" />
    </PeekSheet>
  );
}

function Opener() {
  const peek = usePeek();
  return (
    <>
      <button type="button" onClick={() => peek.open(file)}>
        Open file
      </button>
      <button type="button" onClick={() => peek.open(terminal)}>
        Open terminal
      </button>
      <button type="button" onClick={peek.close}>
        Close
      </button>
      <button
        type="button"
        onClick={() => peek.closeThen(() => document.querySelector<HTMLElement>("#under")?.focus())}
      >
        Go on under it
      </button>
      <div inert={peek.target !== undefined}>
        <input id="under" aria-label="Under the peek" />
      </div>
    </>
  );
}

function show(escapeCloses = true) {
  render(
    <PeekProvider>
      <Opener />
      <Sheet escapeCloses={escapeCloses} />
    </PeekProvider>,
  );
}

function openWith(name: string) {
  const button = screen.getByRole("button", { name });
  button.focus();
  fireEvent.click(button);
  return button;
}

test("a peek takes the keyboard and gives it back when Escape closes it", () => {
  show();
  const opener = openWith("Open file");
  const sheet = screen.getByRole("dialog", { name: "file peek" });
  expect(sheet).toHaveFocus();
  fireEvent.keyDown(sheet, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(opener).toHaveFocus();
});

test("one peek shows at a time, and the keyboard returns to where it was before the first", () => {
  show();
  const opener = openWith("Open file");
  openWith("Open terminal");
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  const sheet = screen.getByRole("dialog", { name: "terminal peek" });
  sheet.focus();
  fireEvent.keyDown(sheet, { key: "Escape" });
  expect(opener).toHaveFocus();
});

test("Escape stays with content that asks for it", () => {
  show(false);
  openWith("Open terminal");
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeVisible();
});

test("Escape that ends a composition does not close the peek", () => {
  show();
  openWith("Open file");
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Body" }), {
    key: "Escape",
    isComposing: true,
  });
  expect(screen.getByRole("dialog")).toBeVisible();
});

test("a press beside the sheet closes it, a press on it does not", () => {
  show();
  openWith("Open file");
  fireEvent.click(screen.getByRole("dialog"));
  expect(screen.getByRole("dialog")).toBeVisible();
  fireEvent.click(document.querySelector('[data-slot="peek-veil"]')!);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the keyboard stays where the person put it while the peek was open", () => {
  show();
  openWith("Open file");
  const close = screen.getByRole("button", { name: "Close" });
  close.focus();
  fireEvent.click(close);
  expect(close).toHaveFocus();
});

test("what goes on under the peek runs when the panes take the keyboard again", () => {
  show();
  openWith("Open file");
  fireEvent.click(screen.getByRole("button", { name: "Go on under it" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByRole("textbox", { name: "Under the peek" })).toHaveFocus();
});
