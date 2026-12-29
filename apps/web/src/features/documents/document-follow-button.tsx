import { createFollowers, setFollowingOptimistically } from "@sigo/comments/client";
import { useStore } from "@sigo/state/react";
import { useMemo } from "react";

import { taskActivityRoster } from "../tasks/task-activity-people.tsx";
import { TaskFollowButton } from "../tasks/task-follow-button.tsx";
import { useWorkspaceTasksSession } from "../tasks/workspace-tasks-sync-context.tsx";

export function DocumentFollowButton({ documentId }: { readonly documentId: string }) {
  const { session, currentAccountId, members, syncStatus } = useWorkspaceTasksSession();
  const followers = useMemo(
    () => createFollowers(session, { kind: "document", id: documentId }),
    [session, documentId],
  );
  const { known, accountIds } = useStore(followers, (state) => state);
  if (!known || currentAccountId === null || syncStatus === "upgrade-required") return null;
  return (
    <TaskFollowButton
      document
      followers={accountIds}
      accountId={currentAccountId}
      roster={taskActivityRoster(members)}
      onChange={(following) => {
        // A refusal is reported through onMutationRejected.
        void setFollowingOptimistically(session, {
          subject: { kind: "document", id: documentId },
          following,
          accountId: currentAccountId,
        }).catch(() => undefined);
      }}
    />
  );
}
