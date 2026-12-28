import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, expect, test, vi } from "vitest";

import { toast } from "../../ui/index.ts";
import { forgetBotWorkOf } from "./bot-drafts.ts";
import type { SaveBotDocumentFn } from "./bot-materials-import.ts";
import { HomePanel } from "./testing/home-panel.tsx";
import { iris, irisDocuments } from "./testing/iris.ts";

vi.mock("../environment/use-open-terminal-pane.ts", () => ({
  useOpenTerminalPane: () => () => undefined,
}));

afterEach(() => {
  forgetBotWorkOf(undefined);
  act(() => {
    toast.dismiss();
  });
});

const editor = () => screen.getByRole("textbox", { name: "Rules" });
const write = (value: string) => fireEvent.change(editor(), { target: { value } });
const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));

function rules(
  onSaveDocument: SaveBotDocumentFn,
  over: Partial<ComponentProps<typeof HomePanel>> = {},
) {
  const { bot = iris } = over;
  return (
    <HomePanel key={bot.id} first={{ page: "rules" }} onSaveDocument={onSaveDocument} {...over} />
  );
}

const withRules = (content: string) =>
  irisDocuments.map((doc) => (doc.kind === "soul" ? Object.assign({}, doc, { content }) : doc));

test("the text is saved when it is left, and Undo brings the old one back", async () => {
  const save = vi.fn<SaveBotDocumentFn>(async () => undefined);
  render(rules(save));
  fireEvent.blur(editor());
  expect(save).not.toHaveBeenCalled();

  write("# Iris\nAsk first.");
  expect(save).not.toHaveBeenCalled();
  fireEvent.blur(editor());
  expect(save).toHaveBeenCalledExactlyOnceWith("soul", "# Iris\nAsk first.");
  await waitFor(() => expect(screen.getByText("Rules saved")).toBeVisible());
  press("Undo");
  expect(save).toHaveBeenLastCalledWith("soul", "# Iris");
  await screen.findByText("Undone");
});

test("a page that goes away saves its text too", () => {
  const save = vi.fn<SaveBotDocumentFn>(async () => undefined);
  render(rules(save));
  write("New rules");
  press("Back to Knowledge");
  expect(save).toHaveBeenCalledExactlyOnceWith("soul", "New rules");
});

test("a save that fails keeps the text, says so, and can be tried again", async () => {
  const save = vi.fn<SaveBotDocumentFn>().mockRejectedValueOnce(new Error("offline"));
  save.mockResolvedValue(undefined);
  render(rules(save));
  write("New rules");
  fireEvent.blur(editor());
  expect(await screen.findByText("Could not save Rules. Your text is still here.")).toBeVisible();
  expect(editor()).toHaveValue("New rules");

  press("Try again");
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save).toHaveBeenLastCalledWith("soul", "New rules");
});

test("a text that could not be saved waits for its own Bot, and its row says so", async () => {
  const save = vi.fn<SaveBotDocumentFn>().mockRejectedValue(new Error("offline"));
  const { rerender } = render(rules(save));
  write("New rules");
  press("Back to Knowledge");
  expect(await screen.findByRole("button", { name: /^Rules.*Unsaved/ })).toBeVisible();

  rerender(rules(save, { bot: { ...iris, id: "bot_other", name: "Nova" } }));
  expect(editor()).toHaveValue("# Iris");
  rerender(rules(save));
  expect(editor()).toHaveValue("New rules");
});

test("a text that somebody else changed meanwhile is not written over without an answer", async () => {
  const save = vi.fn<SaveBotDocumentFn>(async () => undefined);
  const { rerender } = render(rules(save));
  write("My rules");
  rerender(rules(save, { documents: withRules("Their rules") }));
  fireEvent.blur(editor());
  expect(save).not.toHaveBeenCalled();
  expect(editor()).toHaveValue("My rules");
  expect(screen.getByText("Rules changed while you were writing. Which text stays?")).toBeVisible();

  press("Mine");
  await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith("soul", "My rules"));
});

test("The newer one shows what somebody else wrote", () => {
  const save = vi.fn<SaveBotDocumentFn>(async () => undefined);
  const { rerender } = render(rules(save));
  write("My rules");
  rerender(rules(save, { documents: withRules("Their rules") }));
  press("The newer one");
  expect(editor()).toHaveValue("Their rules");
  expect(screen.queryByRole("button", { name: "Mine" })).toBeNull();
  expect(save).not.toHaveBeenCalled();
});
