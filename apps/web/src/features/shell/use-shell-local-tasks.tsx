import type { AccountLocalTask } from "@sigo/bots/headless";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useState } from "react";

import { botLink } from "../bots/bot-links.ts";
import { LocalTaskDialog } from "../bots/local-task-dialog.tsx";
import {
  EnvironmentContext,
  environmentSessionForRoute,
} from "../environment/environment-context.ts";
import { useWebAccessState } from "../security/access-scopes.ts";

/** What names the Task of a card that is open over the page. */
type OpenedTask = Pick<AccountLocalTask, "environmentId" | "botId" | "taskId">;

/** The Local Tasks under `Needs you`, and the card that a row opens over any page. */
export function useShellLocalTasks(
  service: URL,
  tasks: readonly AccountLocalTask[],
  computerName: (environmentId: string) => string | undefined,
) {
  const context = useRouteContext({ from: "__root__" });
  const navigate = useNavigate();
  const [opened, setOpened] = useState<OpenedTask>();
  const session = useWebAccessState(() =>
    opened ? environmentSessionForRoute(context, service, opened.environmentId) : undefined,
  );
  const close = () => setOpened(undefined);
  return {
    openCard: setOpened,
    rows: {
      tasks,
      // What was said before is part of an answer to an agent, so its card is in the conversation (decision 0208).
      onOpen: (task: AccountLocalTask) => {
        if (task.bot && (task.waitsFor === "question" || task.waitsFor === "guardrail"))
          void navigate(botLink(task.environmentId, task.botId));
        else setOpened(task);
      },
    },
    dialog: opened && session && (
      <EnvironmentContext value={session}>
        <LocalTaskDialog
          key={`${opened.environmentId}:${opened.taskId}`}
          environmentId={opened.environmentId}
          botId={opened.botId}
          taskId={opened.taskId}
          computerName={computerName(opened.environmentId)}
          onOpenChat={(outside) => {
            close();
            void navigate({ ...botLink(opened.environmentId, opened.botId), search: { outside } });
          }}
          onClose={close}
        />
      </EnvironmentContext>
    ),
  };
}

export type ShellLocalTasks = ReturnType<typeof useShellLocalTasks>["rows"];
