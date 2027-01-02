import { openCollabDocument, type CollabDocumentSession } from "@sigo/collab/client";
import { formatTaskDescriptionRoomId } from "@sigo/collab/schema";
import { readTaskChecklist, type TaskDeliveryFinding } from "@sigo/tasks/contract";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { checklistStandOf, type ChecklistAnswer } from "./task-checklist-answer.ts";
import { TaskCollabDescriptionEditor } from "./task-collab-description-editor.tsx";
import { TaskDescriptionSection } from "./task-description-section.tsx";
import { makeTask } from "./testing/task-detail-fixture.tsx";

const sessions: CollabDocumentSession[] = [];
afterEach(async () => {
  cleanup();
  await Promise.all(sessions.splice(0).map((session) => session.destroy()));
});

const met = (item: string, note = ""): TaskDeliveryFinding => ({ item, finding: "met", note });
const open = (item: string, note: string): TaskDeliveryFinding => ({
  item,
  finding: "not_verified",
  note,
});

function answerWith(
  findings: readonly TaskDeliveryFinding[],
  more: Partial<ChecklistAnswer> = {},
): ChecklistAnswer {
  return {
    id: "work-2",
    agentName: "Claude Code",
    revision: "r2",
    findings,
    isSettled: false,
    ...more,
  };
}

async function edit(markdown: string, answer: ChecklistAnswer) {
  const session = openCollabDocument({
    workspaceId: "ws-pay",
    roomId: formatTaskDescriptionRoomId("t-41"),
    serviceOrigin: "https://api.sigo.test",
    getToken: () => "token",
    online: false,
    persistence: false,
    user: { name: "Leen", color: "var(--label-violet)" },
  });
  sessions.push(session);
  await session.localReady;
  session.setMarkdown(markdown);
  const onChecklistStand = vi.fn();
  render(
    <TaskCollabDescriptionEditor
      workspaceId="ws-pay"
      serviceOrigin="https://api.sigo.test"
      task={makeTask({ id: "t-41", title: "Fix Safari pay click" })}
      isClosedTask={false}
      isOffline={false}
      readOnly={false}
      getToken={async () => "token"}
      sessionOverride={session}
      answer={answer}
      onChecklistStand={onChecklistStand}
    />,
  );
  const text = await screen.findByRole("textbox", { name: "Description" });
  return { session, text, stand: () => onChecklistStand.mock.lastCall?.[0] as unknown };
}

const rows = (text: HTMLElement) =>
  [...text.querySelectorAll<HTMLElement>("li")].map((row) => row.dataset["verdict"] ?? "");

it("shows each verdict beside its words, in every list, and one line on who checked", async () => {
  const markdown =
    "Before\n\n- [ ] Opens fast\n- [x] Chrome works\n\nAnd for the reader:\n\n- [ ] VoiceOver reads the price\n\nAfter";
  const { session, text, stand } = await edit(
    markdown,
    answerWith([
      met("Opens fast", "120 ms at most."),
      met("Chrome works"),
      open("VoiceOver reads the price", "No device."),
    ]),
  );
  await waitFor(() => expect(rows(text)).toEqual(["met", "met", "not_verified"]));
  expect(stand()).toBe("answered");
  const by = within(text).getByText("Checked by Claude Code in r2. 2 of 3 met");
  const lists = text.querySelectorAll("ul");
  expect(lists).toHaveLength(2);
  expect(lists[1]?.nextElementSibling).toContainElement(by);
  expect(within(text).getByText("No device.")).toBeVisible();

  expect(within(text).queryByText("120 ms at most.")).toBeNull();
  const arrow = within(text).getByRole("button", { name: "What shows it: Opens fast" });
  await userEvent.click(arrow);
  expect(arrow).toHaveAttribute("aria-expanded", "true");
  expect(within(text).getByText("120 ms at most.")).toBeVisible();

  // A tick is a fact of its own: it is in the text, and no verdict or count follows it.
  await userEvent.click(within(text).getAllByRole("checkbox")[2]!);
  await waitFor(() => expect(session.getMarkdown()).toContain("- [x] VoiceOver"));
  expect(rows(text)).toEqual(["met", "met", "not_verified"]);
  expect(by).toBeVisible();
  expect(session.getMarkdown()).toBe(markdown.replace("[ ] VoiceOver", "[x] VoiceOver"));
});

it("gives the checkboxes back when the words change, and the verdicts when they are back", async () => {
  const { session, text, stand } = await edit(
    "- [ ] Opens fast\n- [ ] \u652f\u4ed8\u6309\u94ae\u53ef\u4ee5\u70b9\u51fb",
    answerWith([met("Opens fast"), open("\u652f\u4ed8\u6309\u94ae\u53ef\u4ee5\u70b9\u51fb", "")]),
  );
  await waitFor(() => expect(rows(text)).toEqual(["met", "not_verified"]));
  act(() => session.setMarkdown("- [ ] Opens fast\n- [ ] \u6309\u94ae\u53ef\u4ee5\u70b9\u51fb"));
  await waitFor(() => expect(rows(text)).toEqual(["", ""]));
  expect(stand()).toBe("changed");
  expect(within(text).queryByText(/^Checked by/)).toBeNull();
  expect(text.querySelector("[data-verdict-part]")).toBeNull();
  act(() =>
    session.setMarkdown(
      "New first line.\n\n- [x] Opens fast\n- [ ] \u652f\u4ed8\u6309\u94ae\u53ef\u4ee5\u70b9\u51fb",
    ),
  );
  await waitFor(() => expect(rows(text)).toEqual(["met", "not_verified"]));
  expect(stand()).toBe("answered");
});

it.each([
  ["nested", "- [ ] Outer\n  - [ ] Inner\n- [ ] Last"],
  ["other ways to write the same", "* [ ] Use _this_ and __that__\n* [x] Call `pay()`  now"],
  [
    "in a toggle",
    "<details>\n<summary>More</summary>\n\n- [ ] Hidden\n\n</details>\n\n- [ ] Shown",
  ],
  ["quoted ones are no items", "> - [ ] An example\n\n- [ ] A real one"],
])("finds the items that the agent was given: %s", async (_name, markdown) => {
  const items = readTaskChecklist(markdown);
  const { text, stand } = await edit(markdown, answerWith(items.map((item) => met(item))));
  await waitFor(() => expect(stand()).toBe("answered"));
  expect(rows(text).filter(Boolean)).toHaveLength(items.length);
});

it("shows a tick that was made where the text is only read, and no empty box", () => {
  const task = makeTask({
    id: "t-41",
    title: "Fix Safari pay click",
    descriptionMarkdown: "- [ ] Opens `fast`\n\nThen\n\n- [x] VoiceOver reads the price",
  });
  const findings = [met("Opens `fast`"), open("VoiceOver reads the price", "No device.")];
  render(<TaskDescriptionSection task={task} readOnly answer={answerWith(findings)} />);
  expect(screen.getAllByRole("list", { name: "Checklist" })).toHaveLength(2);
  expect(screen.getAllByRole("img", { name: "Ticked" })).toHaveLength(1);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getAllByText(/^Checked by Claude Code in r2/)).toHaveLength(1);
  expect(checklistStandOf(task.descriptionMarkdown, findings)).toBe("answered");
  expect(checklistStandOf("- [ ] Opens slowly", findings)).toBe("changed");
});
