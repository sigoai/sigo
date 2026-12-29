import { cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";

import { CommentBody } from "../src/features/comments/comment-body.tsx";
import { CommentComposer } from "../src/features/comments/comment-composer.tsx";
import { documentEnd, documentStart, submitComment, undo } from "./browser-keys.ts";

import "../src/styles.css";

// The field and the text of a comment (TaskActivity board, decision 0215), with the real keys, input method, and layout
// of a browser: jsdom has none of them.

const onSubmit = vi.fn<(markdown: string) => void>();
const onPageKey = vi.fn<(key: string) => void>();
/** The page that owns the draft. */
function Page({ initial = "", problem }: { initial?: string; problem?: string }) {
  const [value, setValue] = useState(initial);
  return (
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
        problem={problem}
      />
      <output>{value}</output>
      <button type="button" onClick={() => setValue(`**Refused**\n\n${value}`)}>
        Refuse
      </button>
    </div>
  );
}

const field = () => screen.getByRole("textbox", { name: "Add a comment" });
const draft = () => screen.getByRole("status").textContent;
const button = () => screen.queryByRole("button", { name: "Comment" });
const listen = (event: KeyboardEvent) => onPageKey(event.key);

beforeEach(() => {
  document.addEventListener("keydown", listen);
});

afterEach(() => {
  document.removeEventListener("keydown", listen);
  cleanup();
  vi.clearAllMocks();
});

test("is one line high, grows with its text, and has a foot with the focus or text", async () => {
  render(<Page />);
  const box = field().closest("[data-open]");
  if (!box) throw new Error("The field has no box.");
  expect(box.getBoundingClientRect().height).toBe(36);
  expect(button()).toBeNull();

  await userEvent.click(field());
  expect(button()).toBeDisabled();
  const oneLine = box.getBoundingClientRect().height;

  await userEvent.keyboard("One{Enter}Two");
  expect(box.getBoundingClientRect().height).toBeGreaterThan(oneLine + 20);
  expect(button()).toBeEnabled();

  await userEvent.keyboard("{Escape}");
  expect(field()).not.toHaveFocus();
  expect(draft()).toBe("One\n\nTwo");
  expect(button()).toBeEnabled();
});

test("Cmd+Enter or Ctrl+Enter posts the text once, and the field is empty for the next one", async () => {
  render(<Page />);
  await userEvent.click(field());
  await userEvent.keyboard(`Fixed in 17.2${submitComment}`);
  expect(onSubmit.mock.calls).toEqual([["Fixed in 17.2"]]);
  expect(field()).toHaveTextContent("");
  expect(field()).toHaveFocus();

  // Undo is for the text being written. It does not bring back what was posted.
  await userEvent.keyboard(undo);
  expect(draft()).toBe("");
});

test("nothing is posted without text, and the key still belongs to the field", async () => {
  render(<Page />);
  await userEvent.click(field());
  await userEvent.keyboard(`  {Enter}- ${submitComment}`);
  expect(onSubmit).not.toHaveBeenCalled();
  expect(button()).toBeDisabled();
  expect(onPageKey.mock.calls.filter(([key]) => key === "Enter")).toHaveLength(1);
});

test("the Enter that ends a composition only ends it", async () => {
  render(<Page />);
  await userEvent.click(field());
  const session = cdp();
  await session.send("Input.imeSetComposition", {
    text: "queren",
    selectionStart: 6,
    selectionEnd: 6,
  });
  for (const modifiers of [0, 4]) {
    // Key code 229 is what a browser reports for a key that the input method has taken. 4 is Command.
    await session.send("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 229,
      modifiers,
    });
  }
  await session.send("Input.insertText", { text: "确认" });

  await expect.poll(draft).toBe("确认");
  expect(field().querySelectorAll("p")).toHaveLength(1);
  expect(onSubmit).not.toHaveBeenCalled();
});

test("the button posts, and gives the focus back to the field", async () => {
  render(<Page initial="Ready" />);
  const post = button();
  if (!post) throw new Error("The field has text, so it has a button.");
  await userEvent.click(post);
  expect(onSubmit).toHaveBeenCalledWith("Ready");
  await expect.poll(() => document.activeElement).toBe(field());
});

test("says why a text is too long, and posts it when it fits", async () => {
  render(<Page initial={"a".repeat(65_537)} />);
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Too long to post. A comment can have up to 65,536 characters. Remove 1.",
  );
  expect(button()).toBeDisabled();
  await userEvent.click(field());
  await userEvent.keyboard(submitComment);
  expect(onSubmit).not.toHaveBeenCalled();

  await userEvent.keyboard(`${documentEnd}{Backspace}${submitComment}`);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(onSubmit).toHaveBeenCalledWith("a".repeat(65_536));
});

test("shows a text that comes back, with the reason", async () => {
  const { rerender } = render(<Page />);
  await userEvent.click(field());
  await userEvent.keyboard("typed since");
  await userEvent.click(screen.getByRole("button", { name: "Refuse" }));
  rerender(<Page problem="Not posted. Your text is still here." />);
  await expect.poll(() => field().querySelector("strong")?.textContent).toBe("Refused");
  expect(screen.getByRole("alert")).toHaveTextContent("Not posted. Your text is still here.");

  await userEvent.click(field());
  await userEvent.keyboard(`${documentEnd}!${submitComment}`);
  expect(onSubmit).toHaveBeenCalledWith("**Refused**\n\ntyped since!");
});

test.each([
  ["bold", "**Bold** text"],
  ["a bullet list", "- One\n- Two\n  - Inside"],
  ["a numbered list", "1. One\n2. Two"],
  ["a checklist", "- [ ] Open\n- [x] Done"],
  ["inline code", "See `pointerup`"],
  ["a code block", "```ts\nconst a = 1;\n\nrun(a);\n```"],
  ["a quote", "> Keep Chrome unchanged"],
  ["a link", "The [trace](https://example.test/trace)"],
  ["Chinese", "已在 **17.2** 上确认"],
])("keeps the Markdown of %s", async (_name, markdown) => {
  render(<Page initial={markdown} />);
  await userEvent.click(field());
  // A letter in and out again: the text goes through the editor and back.
  await userEvent.keyboard(`${documentStart}x`);
  await expect.poll(draft).not.toBe(markdown);
  await userEvent.keyboard(`{Backspace}${submitComment}`);
  expect(onSubmit).toHaveBeenCalledWith(markdown);
});

test("writes a checklist and a code block with the keys of the description editor", async () => {
  render(<Page />);
  await userEvent.click(field());
  await userEvent.keyboard("- [[ ] Test on an iPad{Enter}{Enter}/code{Enter}pnpm test");
  expect(draft()).toBe("- [ ] Test on an iPad\n\n```\npnpm test\n```");
});

test("a checkbox typed in a list changes only its own line", async () => {
  render(<Page />);
  await userEvent.click(field());
  await userEvent.keyboard("- One{Enter}[[x] Two");
  expect(draft()).toBe("- One\n- [x] Two");
});

test("the block menu opens where the window has room for it", async () => {
  const view = render(<Page />);
  Object.assign(view.container.style, { position: "absolute", bottom: "0", left: "0" });
  await userEvent.click(field());
  await userEvent.keyboard("/");
  const menu = screen.getByRole("menu").getBoundingClientRect();
  expect(menu.top).toBeGreaterThanOrEqual(0);
  expect(menu.bottom).toBeLessThanOrEqual(field().getBoundingClientRect().bottom);
});

test("Esc closes the block menu first, and the menu offers no files yet", async () => {
  render(<Page />);
  await userEvent.click(field());
  await userEvent.keyboard("/");
  expect(screen.getByRole("menu", { name: "Insert block" })).toBeVisible();
  expect(screen.queryByRole("menuitem", { name: /Image/ })).toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("menu")).toBeNull();
  expect(field()).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  expect(field()).not.toHaveFocus();
});

const lines = (count: number) =>
  Array.from({ length: count }, (_, index) => `- Line ${String(index + 1)}`).join("\n");

test("cuts a comment after eight lines, and shows all of it on request", async () => {
  render(
    <div style={{ width: 640 }}>
      <CommentBody markdown={lines(8)} />
      <CommentBody markdown={`${lines(12)}\n- [last](https://example.test)`} />
    </div>,
  );
  const [fits, cut] = document.querySelectorAll("[data-folded]");
  expect(fits?.getBoundingClientRect().height).toBe(176);
  expect(cut?.getBoundingClientRect().height).toBe(176);
  await userEvent.click(screen.getByRole("button", { name: "Show all" }));
  expect(cut?.getBoundingClientRect().height).toBe(13 * 22);

  await userEvent.click(screen.getByRole("button", { name: "Show less" }));
  expect(cut?.getBoundingClientRect().height).toBe(176);
  // Tab must not lead to a link nobody can see.
  screen.getByRole("link", { name: "last" }).focus();
  await expect.poll(() => cut?.getBoundingClientRect().height).toBe(13 * 22);
});

test("a press beside an empty field reaches what was pressed, though the field then shrinks", async () => {
  const onPress = vi.fn();
  render(
    <div style={{ height: 300, overflowY: "auto" }}>
      <div style={{ height: 230 }} />
      <button type="button" style={{ display: "block", height: 20 }} onClick={onPress}>
        Above
      </button>
      <Page />
    </div>,
  );
  field().focus();
  await vi.waitFor(() => expect(button()).not.toBeNull());
  const scroller = field().closest("[style*=overflow]")!;
  scroller.scrollTop = scroller.scrollHeight;
  await userEvent.click(screen.getByRole("button", { name: "Above" }));
  expect(onPress).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(button()).toBeNull());
});
