import { useStore } from "@sigo/state/react";

import { OperationApprovalCard } from "../../ui/operation-approval-card.tsx";
import { useAccountWorkspaceInbox } from "../workspaces/workspace-inbox-items.tsx";
import { useAccountInbox } from "./account-inbox.ts";
import { DeviceRequests } from "./device-requests.tsx";
import { requestId } from "./held-answers.ts";
import { rowKey } from "./inbox-rows.tsx";
import { WaitingCard } from "./waiting-card.tsx";

/** What needs you on every computer, on the first page. Here it is answered; the sidebar opens it. */
export function HomeInbox() {
  const { view, devices, answers, decide, now } = useAccountInbox();
  const workspaceItems = useAccountWorkspaceInbox(true).items.length;
  const { answered, problems } = useStore(answers.store, (state) => state);
  const waiting = view.waiting.filter(
    ({ request }) => !request || !answered.has(requestId(request)),
  );
  const approvals = view.approvals.filter(
    ({ state }) => state === "pending" || state === "executing",
  );
  const nothing = waiting.length + approvals.length + devices.length === 0;
  return (
    <section aria-labelledby="home-inbox" data-slot="home-inbox" className="flex flex-col gap-3">
      <h2 id="home-inbox" className="m-0 text-title font-semibold text-fg">
        Inbox
      </h2>
      {nothing && workspaceItems === 0 && (
        <p role="status" className="m-0 text-body text-fg-muted">
          {view.loading ? "Checking your computers…" : "Nothing needs you right now."}
        </p>
      )}
      {devices.map((item) => (
        <DeviceRequests key={item.environmentId} item={item} now={now} />
      ))}
      {approvals.map((approval) => (
        <OperationApprovalCard
          key={approval.id}
          approval={approval}
          onDecision={(decision) => decide(approval, decision)}
        />
      ))}
      {waiting.length > 0 && (
        <ul aria-label="Needs you" className="m-0 flex list-none flex-col gap-3 p-0">
          {waiting.map((entry) => (
            <WaitingCard
              key={entry.request ? requestId(entry.request) : rowKey(entry.reference)}
              entry={entry}
              computer={view.computerNames.get(entry.reference.environmentId) ?? "this computer"}
              problem={entry.request ? problems.get(requestId(entry.request)) : undefined}
            />
          ))}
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
