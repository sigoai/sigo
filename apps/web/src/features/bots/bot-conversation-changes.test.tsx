import { createBotConversationStore } from "@sigo/bots/client";
import { botConversationListView, type BotConversationSummary } from "@sigo/bots/contract";
import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import type { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { useStore } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vitest";

import { Toaster } from "../../ui/index.ts";
import { BotConversationDeleteDialog } from "./bot-conversation-delete-dialog.tsx";
import { BotConversationTitleName } from "./bot-conversation-title.tsx";
import { BotConversationsPage } from "./bot-conversations-page.tsx";
import { homeTasks } from "./testing/home-tasks.ts";
import { iris } from "./testing/iris.ts";
import { useBotConversationActions } from "./use-bot-conversation-actions.ts";

// What the owner does with a Side conversation (decision 0238): its menu, the name as a field, and the question before a
// delete, over the real actions of the page and a computer that answers.

function summary(id: string, more: Partial<BotConversationSummary> = {}): BotConversationSummary {
  return {
    id,
    scope: "side",
    title: id,
    titleSource: "first_words",
    lastMessagePreview: "",
    lastMessageSeq: 4,
    readSeq: 4,
    unread: false,
    lastActivityAt: 5,
    archivedAt: null,
    ...more,
  };
}

const NOBODY: readonly string[] = [];
const main = summary(iris.id, { scope: "main", title: "", titleSource: null });
const refunds = summary("side_refunds", { title: "Refunds" });
const safari = summary("side_safari", { title: "Safari 15 support", archivedAt: 9 });

type Reply = Parameters<typeof createFakeRpcClient>[0];

const refused = (sentence: string) =>
  new DaemonRpcError(
    StatusCode.FAILED_PRECONDITION,
    DOMAIN_CODES.BOT_CONVERSATION_NOT_SIDE,
    sentence,
  );

function show(reply: Reply = () => new Promise(() => undefined), over: Partial<PageProps> = {}) {
  const calls = vi.fn(reply);
  render(<Page reply={calls} {...over} />);
  return calls;
}

interface PageProps {
  readonly reply: Reply;
  readonly open?: string;
  readonly online?: boolean;
  readonly working?: readonly string[];
}

/** The list, the name in the title row and the question, with what the page of a Bot does around them. */
function Page({ reply, open = refunds.id, online = true, working = NOBODY }: PageProps) {
  const [queries] = useState(createTestQueryClient);
  const [target] = useState(() => homeTasks([], reply).target);
  const [conversation] = useState(() => {
    const store = createBotConversationStore(iris.id);
    store.apply({
      kind: "snapshot",
      revision: 1,
      environmentId: "env_local",
      bots: [iris],
      conversation: {
        bot: iris,
        outsideConversations: [],
        documents: [],
        decisionCards: [],
        activeTurns: [],
        conversations: [main, refunds, safari],
      },
    });
    return store;
  });
  return (
    <QueryClientProvider client={queries}>
      <Toaster />
      <Changes {...{ target, conversation, open, online, working }} />
    </QueryClientProvider>
  );
}

function Changes({
  target,
  conversation,
  open,
  online,
  working,
}: Required<Omit<PageProps, "reply">> & {
  readonly target: Parameters<typeof useBotConversationActions>[0];
  readonly conversation: Parameters<typeof useBotConversationActions>[2];
}) {
  const list = useStore(conversation.store, ({ live }) => live.conversationList);
  const { actions } = useBotConversationActions(target, iris.id, conversation, {
    online,
    list,
    working,
  });
  const shown = list.find(({ id }) => id === open);
  return (
    <>
      {shown && (
        <BotConversationTitleName
          id={shown.id}
          name={shown.title}
          archived={shown.archivedAt !== null}
          actions={actions}
        />
      )}
      <BotConversationsPage
        botName="Iris"
        view={botConversationListView(list, {
          openId: open,
          waiting: new Set(),
          working: new Set(working),
        })}
        composing={false}
        changes={actions}
        onOpen={() => undefined}
        onNew={() => undefined}
      />
      <BotConversationDeleteDialog botName="Iris" changes={actions} />
    </>
  );
}

const title = () => screen.getByRole("heading", { level: 1, hidden: true });
const row = (name: string | RegExp) =>
  screen
    .queryAllByRole("button", { name, hidden: true })
    .find((button) => button.dataset["slot"] === "bot-conversation-row") as HTMLElement;
const field = () => screen.getByRole<HTMLInputElement>("textbox", { name: /Name of this/ });
const menu = () => screen.findByRole("menu");
const items = async () =>
  within(await menu())
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
const choose = async (name: string) =>
  fireEvent.click(within(await menu()).getByRole("menuitem", { name }));
const openTitleMenu = () =>
  fireEvent.keyDown(within(title()).getByRole("button"), { key: "Enter" });

/** The names that the computer was asked to give. */
const renames = (calls: ReturnType<typeof show>) =>
  calls.mock.calls
    .filter(([{ method }]) => method === "RenameBotConversation")
    .map(([{ input }]) => input["title"]);

test("a right click on a row opens its menu, an archived one has no Archive, and Main has none", async () => {
  show();
  fireEvent.contextMenu(row(/^Refunds/));
  expect(await items()).toEqual(["Rename\u2026", "Archive", "Delete\u2026"]);
  fireEvent.keyDown(await menu(), { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

  fireEvent.contextMenu(row(/^Main conversation/));
  expect(screen.queryByRole("menu")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: /^Archived/ }));
  fireEvent.contextMenu(row(/^Safari/));
  expect(await items()).toEqual(["Rename\u2026", "Delete\u2026"]);
});

test("the name in the title row opens the same menu", async () => {
  show(undefined, { open: safari.id });
  openTitleMenu();
  expect(await items()).toEqual(["Rename\u2026", "Delete\u2026"]);
});

test("nothing is offered while the computer is away", () => {
  show(undefined, { online: false });
  expect(title()).toHaveTextContent("Refunds");
  expect(within(title()).queryByRole("button")).toBeNull();
  fireEvent.contextMenu(row(/^Refunds/));
  expect(screen.queryByRole("menu")).toBeNull();
});

test("Return keeps the new name, which shows in the row and in the title before the computer answers", async () => {
  const calls = show();
  fireEvent.contextMenu(row(/^Refunds/));
  await choose("Rename\u2026");
  expect(field()).toHaveValue("Refunds");
  // All of the old name is selected, so that typing replaces it.
  expect([field().selectionStart, field().selectionEnd]).toEqual([0, "Refunds".length]);
  // An input method owns the Return that chooses a candidate.
  fireEvent.change(field(), { target: { value: "  \u9000\u6b3e " } });
  fireEvent.keyDown(field(), { key: "Enter", isComposing: true });
  expect(renames(calls)).toEqual([]);
  // This Return is used up: the row that gets the keyboard back would take it as a press.
  expect(fireEvent.keyDown(field(), { key: "Enter" })).toBe(false);
  await waitFor(() => expect(title()).toHaveTextContent("\u9000\u6b3e"));
  expect(row(/^\u9000\u6b3e/)).toHaveFocus();
  expect(renames(calls)).toEqual(["\u9000\u6b3e"]);
});

test("the name stays a field when the owner was writing a message before the menu opened", async () => {
  show();
  render(<textarea aria-label="Message Iris" />);
  const message = screen.getByRole("textbox", { name: "Message Iris" });
  // WebKit leaves the keyboard in the message field when a row is pressed.
  message.focus();
  fireEvent.contextMenu(row(/^Refunds/));
  await choose("Rename\u2026");
  // The menu gives the keyboard back a moment after it is gone.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(field()).toHaveFocus();

  fireEvent.keyDown(field(), { key: "Escape" });
  message.focus();
  fireEvent.contextMenu(row(/^Refunds/));
  fireEvent.keyDown(await menu(), { key: "Escape" });
  await waitFor(() => expect(message).toHaveFocus());
});

test.each([
  ["Esc", "Something else", "Escape"],
  ["an empty field", "", "Enter"],
  ["a blank field", "   ", "Enter"],
  ["the same name", "Refunds", "Enter"],
])("%s keeps the old name and asks the computer nothing", async (_how, value, key) => {
  const calls = show();
  openTitleMenu();
  await choose("Rename\u2026");
  fireEvent.change(field(), { target: { value } });
  fireEvent.keyDown(field(), { key });
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(title()).toHaveTextContent("Refunds");
  expect(renames(calls)).toEqual([]);
});

test("a name that the computer did not take goes back to the old one and says why", async () => {
  const sentence = "Only a Side conversation can be renamed. This is a Routine conversation.";
  show(() => Promise.reject(refused(sentence)));
  openTitleMenu();
  await choose("Rename\u2026");
  fireEvent.change(field(), { target: { value: "Mine" } });
  fireEvent.keyDown(field(), { key: "Enter" });
  expect(await screen.findByText(sentence)).toBeInTheDocument();
  expect(title()).toHaveTextContent("Refunds");
});

test("a delete says what is lost and what stays, and Cancel deletes nothing", async () => {
  const calls = show();
  openTitleMenu();
  await choose("Delete\u2026");
  const dialog = await screen.findByRole("alertdialog", { name: "Delete \u201cRefunds\u201d?" });
  expect(dialog).toHaveAccessibleDescription(
    "Its messages and the cards in it that you have not answered are deleted for good, but its Tasks stay.",
  );
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(calls).not.toHaveBeenCalled();
});

test("while the Bot answers there, the question says that this stops", async () => {
  show(undefined, { working: [refunds.id] });
  openTitleMenu();
  await choose("Delete\u2026");
  expect(await screen.findByRole("alertdialog")).toHaveAccessibleDescription(
    "Its messages and the cards in it that you have not answered are deleted for good, but its Tasks stay. Iris is answering in it now, and that stops.",
  );
});

test("a delete that failed keeps the question open with a line, and the next try deletes", async () => {
  let answers = 0;
  const calls = show(({ method }) => {
    if (method !== "DeleteBotConversation") return new Promise(() => undefined);
    answers += 1;
    if (answers === 1) throw new Error("The connection is gone.");
    return { deleted: true, bot: { ...iris, needsYouCount: 0 } };
  });
  openTitleMenu();
  await choose("Delete\u2026");
  const dialog = await screen.findByRole("alertdialog");
  const sure = () => within(dialog).getByRole("button", { name: "Delete" });
  fireEvent.click(sure());
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(
    "The computer did not reply. Try again.",
  );
  expect(row(/^Refunds/)).toBeInTheDocument();

  fireEvent.click(sure());
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(row(/^Refunds/)).toBeUndefined();
  expect(row(/^Main conversation/)).toBeDefined();
  expect(calls.mock.calls.map(([{ input }]) => input)).toEqual([
    { botId: iris.id, conversationId: refunds.id },
    { botId: iris.id, conversationId: refunds.id },
  ]);
});
