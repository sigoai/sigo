import type { TaskRow } from "@sigo/tasks/contract";
import { cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";

import { CommentBody } from "../src/features/comments/comment-body.tsx";
import { CommentComposer } from "../src/features/comments/comment-composer.tsx";
import {
  CommentReferencesContext,
  type CommentReferences,
} from "../src/features/comments/comment-references.ts";
import { taskLink } from "../src/features/workspaces/workspaces-links.ts";
import { redo, submitComment, undo } from "./browser-keys.ts";

import "../src/styles.css";

// `@` and `#` in a comment (TaskActivity board, `mentioning`; decision 0215), with the real keys and input
// method of a browser.

const onSubmit = vi.fn<(markdown: string) => void>();

function task(number: number, title: string): TaskRow {
  return {
    id: `task-${number}`,
    number,
    identifier: `PAY-${number}`,
    title,
    statusId: "status_in_review",
    priority: "none",
    assignee: null,
    dueDate: null,
    descriptionMarkdown: "",
    descriptionSource: "client",
    projectId: null,
    outcomeId: null,
    parentTaskId: null,
    subTaskOrderKey: null,
    manualOrderKey: "a",
    labelIds: [],
    createdBy: "mei",
    createdAt: 0,
    updatedAt: number,
    deletedAt: null,
    deletedBy: null,
  };
}

const TASKS = [task(1, "Refund flow"), task(12, "Refund limits"), task(41, "Fix Safari pay click")];
const REFERENCES: CommentReferences = {
  excludedMentionId: "zio",
  people: [
    { id: "mei", name: "Mei", email: "mei@example.test", isGuest: false },
    { id: "zio", name: "zio-314", email: "zio@example.test", isGuest: false },
    { id: "leen", name: "Leen", email: "leen@example.test", isGuest: false },
    { id: "sam", name: "Sam", email: "sam@example.test", isGuest: true },
  ],
  tasks: {
    linkTo: (key) => taskLink("payments", key),
    currentId: "task-41",
    rows: {
      get: (id) => TASKS.find((row) => row.id === id),
      list: () => TASKS,
      getState: () => TASKS,
      getInitialState: () => TASKS,
      subscribe: () => () => undefined,
    },
    statusName: () => "In review",
    statusGlyph: () => null,
  },
};

function Page({ references = REFERENCES }: { references?: CommentReferences }) {
  const [value, setValue] = useState("");
  return (
    <CommentReferencesContext value={references}>
      <div style={{ width: 640, padding: 24 }}>
        <CommentComposer
          label="Add a comment"
          value={value}
          onValueChange={setValue}
          submitLabel="Comment"
          onSubmit={(markdown) => {
            onSubmit(markdown);
            setValue("");
          }}
        />
        <output>{value}</output>
      </div>
    </CommentReferencesContext>
  );
}

const field = () => screen.getByRole("textbox", { name: "Add a comment" });
const draft = () => screen.getByRole("status").textContent;
const options = () =>
  [...document.querySelectorAll("[role=listbox] [role=option]")].map(
    (option) => option.textContent,
  );
const selected = () => screen.getByRole("option", { selected: true }).textContent;

async function write(keys: string) {
  await userEvent.click(field());
  await userEvent.keyboard(keys);
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test("@ lists the members but not the writer, and says who is a Guest", async () => {
  render(<Page />);
  await write("Can you @");
  expect(screen.getByRole("listbox", { name: "People" })).toBeVisible();
  expect(options()).toEqual(["MMei", "LLeen", "SSamGuest"]);
  expect(field()).toHaveAttribute(
    "aria-activedescendant",
    screen.getByRole("option", { selected: true }).id,
  );
});

test("two members with one name are told apart by their addresses", async () => {
  const twin = { id: "sam2", name: "Sam", email: "lake@example.test", isGuest: false };
  render(<Page references={{ ...REFERENCES, people: [...REFERENCES.people, twin] }} />);
  await write("@");
  expect(options()).toEqual([
    "MMei",
    "LLeen",
    "SSam sam@example.testGuest",
    "SSam lake@example.test",
  ]);
});

test("the keys choose a person, and Enter and Esc belong to the list while it is open", async () => {
  render(<Page />);
  await write("@");
  await userEvent.keyboard("{ArrowDown}");
  expect(selected()).toBe("LLeen");
  await userEvent.keyboard("{ArrowUp}{ArrowUp}");
  expect(selected()).toBe("SSamGuest");

  await userEvent.keyboard("{Escape}");
  expect(options()).toEqual([]);
  expect(field()).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(field()).not.toHaveFocus();
  expect(draft()).toBe("@");

  // Coming back does not open what was closed.
  await userEvent.click(field());
  expect(options()).toEqual([]);

  // Cmd+Enter or Ctrl+Enter does not post a name that is half written.
  await write(`{End} @le${submitComment}`);
  expect(onSubmit).not.toHaveBeenCalled();
  expect(draft()).toBe("@ [@Leen](sigo://member/leen)");
  await userEvent.keyboard(submitComment);
  expect(onSubmit.mock.calls).toEqual([["@ [@Leen](sigo://member/leen)"]]);
});

test("a press chooses, and the list goes with the focus", async () => {
  render(<Page />);
  await write("@me");
  await userEvent.click(screen.getByRole("option"));
  expect(draft()).toBe("[@Mei](sigo://member/mei)");
  expect(field()).toHaveFocus();

  await userEvent.keyboard("@");
  expect(options()).toHaveLength(3);
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
  expect(field()).not.toHaveFocus();
  expect(options()).toEqual([]);
});

test("a sign inside a word or in code offers nobody, and one after Chinese does", async () => {
  render(<Page />);
  await write("mei@");
  expect(options()).toEqual([]);
  await userEvent.keyboard(" a#");
  expect(options()).toEqual([]);
  await userEvent.keyboard(" `x @");
  expect(options()).toHaveLength(3);
  await userEvent.keyboard("{Escape}{Enter}```{Enter}@");
  expect(options()).toEqual([]);

  cleanup();
  render(<Page />);
  await userEvent.click(field());
  const { send } = cdp() as unknown as { send: (method: string, params: object) => Promise<void> };
  await send("Input.insertText", { text: "\u8bf7\u770b" });
  await userEvent.keyboard("@");
  expect(options()).toHaveLength(3);
});

test("# finds a Task by its number or title, and leaves out the one being discussed", async () => {
  render(<Page />);
  await write("See #");
  expect(screen.getByRole("listbox", { name: "Tasks" })).toBeVisible();
  expect(options()).toEqual(["PAY-12Refund limits", "PAY-1Refund flow"]);
  await userEvent.keyboard("1");
  expect(selected()).toBe("PAY-1Refund flow");
  await userEvent.keyboard("{Backspace}ref lim");
  expect(options()).toEqual(["PAY-12Refund limits"]);
  await userEvent.keyboard("{Enter}");
  expect(draft()).toBe("See [PAY-12](sigo://task/task-12)");
});

test("a typed key becomes a link when it is complete, and Undo takes only the link back", async () => {
  render(<Page />);
  await write("See PAY-1");
  expect(draft()).toBe("See PAY-1");
  await userEvent.keyboard("2");
  expect(draft()).toBe("See PAY-12");
  await userEvent.keyboard(",");
  expect(draft()).toBe("See [PAY-12](sigo://task/task-12),");

  await userEvent.keyboard(undo);
  expect(draft()).toBe("See PAY-12,");
  await userEvent.keyboard(" and");
  expect(draft()).toBe("See PAY-12, and");
});

test("a key at the end is a link in what is posted, but not one in code or without a Task", async () => {
  render(<Page />);
  await write(`PAY-99 \`PAY-12\` UTF-8 pay-1${submitComment}`);
  expect(onSubmit.mock.calls).toEqual([["PAY-99 `PAY-12` UTF-8 [PAY-1](sigo://task/task-1)"]]);
});

test("a link that Undo took back does not return when the text is posted", async () => {
  render(<Page />);
  await write(`PAY-12,${undo} but PAY-12, and PAY-1${submitComment}`);
  expect(onSubmit.mock.calls).toEqual([
    ["PAY-12, but [PAY-12](sigo://task/task-12), and [PAY-1](sigo://task/task-1)"],
  ]);
});

test("a link that Redo makes again is posted", async () => {
  render(<Page />);
  await write(`PAY-12,${undo}${redo}${submitComment}`);
  expect(onSubmit.mock.calls).toEqual([["[PAY-12](sigo://task/task-12),"]]);
});

test("# and a space still make a heading", async () => {
  render(<Page />);
  await write("# Cause");
  expect(draft()).toBe("# Cause");
  expect(options()).toEqual([]);
});

test("reads a deleted Task and a person who left", () => {
  render(
    <CommentReferencesContext value={REFERENCES}>
      <CommentBody markdown="[PAY-9](sigo://task/gone) [@Noor](sigo://member/noor) [@M](sigo://member/mei)" />
    </CommentReferencesContext>,
  );
  expect(screen.getByTitle("This Task was deleted")).toHaveTextContent("PAY-9 Deleted");
  expect(screen.getByTitle("Former member")).toHaveTextContent("@Noor");
  expect(screen.getByText("@Mei")).toBeVisible();
});
