import type { PendingApproval } from "@sigo/access/contract";
import type { ChatSnapshot } from "@sigo/conversations/client";
import type { ChatRequest } from "@sigo/daemon-protocol";
import { useStore } from "@sigo/state/react";
import type { InboxEntry, OperationApproval, TerminalReference } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";

import { useAccountWorkspaceInbox } from "../workspaces/workspace-inbox-items.tsx";
import { useAccountInbox, type AccountInbox } from "./account-inbox.ts";
import { DeviceRequest } from "./device-requests.tsx";
import { answerId, requestKey, saidOf } from "./held-answers.ts";
import { OperationRequest } from "./operation-request.tsx";
import { terminalKey } from "./question-reader.ts";
import { keepPlaces, type Candidate, type ShownItem } from "./shown-items.ts";
import { WaitingCard } from "./waiting-card.tsx";

type Item =
  | {
      readonly kind: "device";
      readonly environmentId: string;
      readonly computer: string;
      readonly request: PendingApproval;
    }
  | { readonly kind: "operation"; readonly approval: OperationApproval }
  | {
      readonly kind: "waiting";
      readonly entry: InboxEntry;
      /** What it asks; undefined while that is read, and for an agent that shows its own screen instead. */
      readonly asked: ChatRequest | undefined;
      readonly reading: boolean;
      /** This browser answered it; it comes back if the answer does not get through. */
      readonly answered: boolean;
    };

const deviceId = (environmentId: string, { deviceId: id, code }: PendingApproval) =>
  JSON.stringify([environmentId, id, code]);

function sameItem(before: Item, after: Item): boolean {
  if (before.kind === "device" && after.kind === "device")
    return (
      deviceId(before.environmentId, before.request) ===
      deviceId(after.environmentId, after.request)
    );
  if (before.kind === "operation" && after.kind === "operation")
    return before.approval.id === after.approval.id;
  if (before.kind !== "waiting" || after.kind !== "waiting") return false;
  const [a, b] = [before.entry, after.entry];
  if (!a.request || !b.request)
    return !a.request && !b.request && terminalKey(a.reference) === terminalKey(b.reference);
  // The options can arrive a moment after the request, so an unread question may be either one.
  const names = [before.asked?.id, after.asked?.id];
  return (
    requestKey(a.request) === requestKey(b.request) &&
    (names[0] === names[1] || names.includes(undefined))
  );
}

/** A request answered elsewhere says so before it leaves (rule A13); one answered here is gone. */
const staysWhenGone = (item: Item) =>
  item.kind !== "waiting" || (!item.answered && item.entry.request !== null);

/** The agent goes on, though the Inbox has not heard of it yet. */
function wentOn({ since }: InboxEntry, chat: ChatSnapshot | undefined): boolean {
  const { phase, answered } = chat?.state?.status ?? {};
  return (
    answered !== undefined &&
    answered.at >= (since ?? 0) &&
    (phase?.case === "working" || phase?.case === "idle")
  );
}

function candidates(
  { view, devices }: AccountInbox,
  chats: ReadonlyMap<string, ChatSnapshot>,
  { answered, leaving }: ReturnType<AccountInbox["answers"]["store"]["getState"]>,
): readonly Candidate<Item>[] {
  return [
    ...devices.flatMap(({ environmentId, computer, requests }) =>
      requests.map((request) => ({
        id: deviceId(environmentId, request),
        value: { kind: "device" as const, environmentId, computer, request },
      })),
    ),
    ...view.approvals.map((approval) => ({
      id: approval.id,
      value: { kind: "operation" as const, approval },
    })),
    ...view.waiting.flatMap((entry) => {
      const terminal = terminalKey(entry.reference);
      const chat = chats.get(terminal);
      if (wentOn(entry, chat)) return [];
      const phase = chat?.state?.status.phase;
      const { request } = entry;
      // Without the request's identity nothing can tell later whether this answer was still for it.
      const asked = request && phase?.case === "asking" ? phase.value.request : undefined;
      return [
        {
          id: JSON.stringify([terminal, request, asked?.id ?? null]),
          value: {
            kind: "waiting" as const,
            entry,
            asked,
            // An agent that stopped on an error asks nothing.
            reading:
              entry.state === "needs_you" &&
              (!chat || (!chat.state && ["idle", "waiting", "live"].includes(chat.connection))),
            answered:
              request !== null &&
              (asked
                ? answered.has(answerId(request, asked.id))
                : leaving.get(requestKey(request)) === saidOf(entry)),
          },
        },
      ];
    }),
  ];
}

const settledOperation = ({ value }: Candidate<Item>) =>
  value.kind === "operation" &&
  value.approval.state !== "pending" &&
  value.approval.state !== "executing";

/** Follows what the shown agents ask while the page shows them. */
function useChats(
  { questions }: AccountInbox,
  shown: readonly TerminalReference[],
): ReadonlyMap<string, ChatSnapshot> {
  const chats = useStore(questions.store, (state) => state.chats);
  const key = JSON.stringify(shown);
  useEffect(() => {
    questions.follow(JSON.parse(key));
  }, [questions, key]);
  useEffect(() => () => questions.follow([]), [questions]);
  return chats;
}

/** What needs you on every computer, on the first page. Here it is answered; the sidebar opens it. */
export function HomeInbox() {
  const inbox = useAccountInbox();
  const { view, answers, now } = inbox;
  const workspaceItems = useAccountWorkspaceInbox(true).items.length;
  const held = useStore(answers.store, (state) => state);
  const [shown, setShown] = useState<readonly ShownItem<Item>[]>([]);
  // One that has just left is followed on, because its chat says who answered it.
  const chats = useChats(inbox, [
    ...view.waiting.filter(({ state }) => state === "needs_you").map(({ reference }) => reference),
    ...shown.flatMap(({ value, gone }) =>
      gone && value.kind === "waiting" ? [value.entry.reference] : [],
    ),
  ]);
  const current = candidates(inbox, chats, held);
  const items = keepPlaces(
    shown,
    // What ended before this page opened is no news.
    current.filter(
      (item) => !settledOperation(item) || shown.some(({ value }) => sameItem(value, item.value)),
    ),
    sameItem,
    staysWhenGone,
  );
  if (items !== shown) setShown(items);
  const visible = items.filter(({ value }) => value.kind !== "waiting" || !value.answered);
  const waits = visible.some((item) => !item.gone && !settledOperation(item));
  const list = visible.map((item, index) => {
    const { id, value, gone } = item;
    if (value.kind === "operation")
      return <OperationRequest key={id} approval={value.approval} gone={gone} />;
    if (value.kind === "device")
      return (
        <DeviceRequest
          key={id}
          request={value.request}
          computer={value.computer}
          client={inbox.clientFor(value.environmentId)}
          gone={gone}
          above={visible
            .slice(0, index)
            .map((before) => before.id)
            .join(" ")}
          now={now}
        />
      );
    const { entry, asked } = value;
    return (
      <WaitingCard
        key={id}
        entry={entry}
        asked={asked}
        reading={value.reading}
        chat={chats.get(terminalKey(entry.reference))}
        computer={view.computerNames.get(entry.reference.environmentId) ?? "this computer"}
        problem={
          entry.request && asked ? held.problems.get(answerId(entry.request, asked.id)) : undefined
        }
        gone={gone}
        onLeft={() => setShown((before) => before.filter((other) => other.id !== id))}
      />
    );
  });
  return (
    <section aria-labelledby="home-inbox" data-slot="home-inbox" className="flex flex-col gap-3">
      <h2 id="home-inbox" className="m-0 text-title font-semibold text-fg">
        Inbox
      </h2>
      {/* A request moves no focus, so it is announced (rule A17); one that leaves is not. */}
      <div aria-live="polite" data-slot="inbox-announcements" className="sr-only">
        {visible.map(
          ({ id, value, gone }) =>
            value.kind === "waiting" &&
            !value.reading &&
            !gone && (
              <p key={id}>
                {`Waiting for reply, ${value.entry.title}: ${value.asked?.questions[0]?.text ?? saidOf(value.entry)}`}
              </p>
            ),
        )}
      </div>
      {!waits && workspaceItems === 0 && (
        <p role="status" className="m-0 text-body text-fg-muted">
          {view.loading ? "Checking your computers…" : "Nothing needs you right now."}
        </p>
      )}
      {list.length > 0 && (
        <ul aria-label="Needs you" className="m-0 flex list-none flex-col gap-3 p-0">
          {list}
        </ul>
      )}
      {workspaceItems > 0 && (
        <p className="m-0 text-body text-fg-muted">
          {`${workspaceItems} Workspace ${workspaceItems === 1 ? "request needs" : "requests need"} you. Answer in the Inbox in the sidebar.`}
        </p>
      )}
    </section>
  );
}
