import type { PendingApproval } from "@sigo/access/contract";
import { useStore } from "@sigo/state/react";
import type { InboxEntry, OperationApproval } from "@sigo/terminals/contract";
import { useEffect, useState } from "react";

import { requestKey } from "../conversations/chat-request.ts";
import { useAccountWorkspaceInbox } from "../workspaces/workspace-inbox-items.tsx";
import { useAccountInbox, type AccountInbox } from "./account-inbox.ts";
import { DeviceRequest } from "./device-requests.tsx";
import { entryQuestion, saidOf, type EntryQuestion } from "./entry-question.ts";
import { answerId } from "./held-answers.ts";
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
      readonly question: EntryQuestion;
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
  const names = [before.question.identity, after.question.identity];
  return (
    requestKey(a.request) === requestKey(b.request) &&
    (names[0] === names[1] || names.includes(undefined))
  );
}

/** A request answered elsewhere says so before it leaves (rule A13); one answered here is gone. */
const staysWhenGone = (item: Item) =>
  item.kind !== "waiting" || (!item.answered && item.entry.request !== null);

function candidates(
  { view, devices, answers, questions }: AccountInbox,
  readings: ReturnType<typeof questions.store.getState>["readings"],
  { answered, leaving }: ReturnType<typeof answers.store.getState>,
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
    ...view.waiting.map((entry) => {
      const reading = readings.get(terminalKey(entry.reference));
      const question = entryQuestion(entry, reading?.entries);
      const { request } = entry;
      const { identity } = question;
      return {
        id: JSON.stringify([terminalKey(entry.reference), request, identity ?? null]),
        value: {
          kind: "waiting" as const,
          entry,
          question,
          reading: identity === undefined && reading?.loading === true,
          answered:
            request !== null &&
            (identity === undefined
              ? leaving.get(requestKey(request)) === saidOf(entry)
              : answered.has(answerId(request, identity))),
        },
      };
    }),
  ];
}

const settledOperation = ({ value }: Candidate<Item>) =>
  value.kind === "operation" &&
  value.approval.state !== "pending" &&
  value.approval.state !== "executing";

/** Reads the options of the agents that wait while the page shows them. */
function useReadings({ view, questions }: AccountInbox) {
  const readings = useStore(questions.store, (state) => state.readings);
  const unread = view.waiting.filter(
    ({ state, request, permission }) => state === "needs_you" && request && !permission,
  );
  const key = JSON.stringify(unread.map(({ reference }) => reference));
  useEffect(() => {
    questions.follow(JSON.parse(key));
  }, [questions, key]);
  useEffect(() => () => questions.follow([]), [questions]);
  return readings;
}

/** What needs you on every computer, on the first page. Here it is answered; the sidebar opens it. */
export function HomeInbox() {
  const inbox = useAccountInbox();
  const { view, answers, now } = inbox;
  const workspaceItems = useAccountWorkspaceInbox(true).items.length;
  const held = useStore(answers.store, (state) => state);
  const readings = useReadings(inbox);
  const [shown, setShown] = useState<readonly ShownItem<Item>[]>([]);
  const current = candidates(inbox, readings, held);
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
    const { request } = value.entry;
    const { identity } = value.question;
    return (
      <WaitingCard
        key={id}
        entry={value.entry}
        question={value.question}
        reading={value.reading}
        computer={view.computerNames.get(value.entry.reference.environmentId) ?? "this computer"}
        problem={request && identity ? held.problems.get(answerId(request, identity)) : undefined}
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
                {`Waiting for reply, ${value.entry.title}: ${value.question.prompt.question}`}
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
