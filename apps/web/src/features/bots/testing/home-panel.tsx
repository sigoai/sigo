import { createBotConversationStore } from "@sigo/bots/client";
import { localTaskHome } from "@sigo/bots/contract";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";

import { Toaster } from "../../../ui/index.ts";
import { ModalStackProvider } from "../../../ui/modal-stack-provider.tsx";
import { createModalStackStore } from "../../../ui/modal-stack-store.ts";
import type { EnvironmentClient } from "../../environment/environment-api.ts";
import { EnvironmentContext } from "../../environment/environment-context.ts";
import { BotHomePanel, type BotHomePanelProps } from "../bot-home-panel.tsx";
import type { BotHomeView } from "../bot-home-view.ts";
import { homeTasks, idleLivePreview } from "./home-tasks.ts";
import { iris, irisDocuments } from "./iris.ts";

const nothing = () => undefined;

/** `Tasks`, `About` and `Settings` of Iris with what the page around them does: it holds what is shown. */
export function HomePanel({
  first,
  ...over
}: Partial<Omit<BotHomePanelProps, "view" | "taskHome">> & { readonly first: BotHomeView }) {
  const [view, setView] = useState(first);
  const [queries] = useState(createTestQueryClient);
  const [modals] = useState(createModalStackStore);
  const [conversation] = useState(() => createBotConversationStore(iris.id));
  const [now] = useState(() => Date.now());
  const [session] = useState(() => ({
    client: {
      target: { via: "local", environmentId: "env_local" },
      // The computer answers nothing of what the rows ask it.
      rpc: createFakeRpcClient(() => new Promise<unknown>(nothing)),
    } as unknown as EnvironmentClient,
    host: true,
    environmentId: "env_local",
    local: true,
    localEnvironmentId: "env_local",
    service: undefined,
    relayAccount: undefined,
  }));
  const tasks = over.tasks ?? homeTasks();
  return (
    <QueryClientProvider client={queries}>
      <EnvironmentContext value={session}>
        <ModalStackProvider store={modals}>
          <Toaster />
          <BotHomePanel
            environmentId="env_local"
            bot={iris}
            conversation={conversation}
            conversations={null}
            livePreview={idleLivePreview}
            modelReadiness={undefined}
            documents={irisDocuments}
            computerName="Studio"
            canReadLive
            offlineComputer={undefined}
            cloudUsage={undefined}
            savingDocument={false}
            updatingBot={false}
            updatingPolicy={false}
            deletingBot={false}
            onOpenTask={(taskId) => setView({ page: "task", taskId })}
            onShowTask={nothing}
            onOpenTerminal={nothing}
            onOpenWork={nothing}
            onOpenMigration={nothing}
            onTogglePause={nothing}
            onStartFresh={nothing}
            onTryAgain={nothing}
            onUpdateAutonomy={nothing}
            onRename={nothing}
            onChangeAvatar={nothing}
            onSaveDocument={async () => undefined}
            onDelete={nothing}
            onWrite={nothing}
            {...over}
            tasks={tasks}
            taskHome={localTaskHome(tasks.tasks ?? [], {
              agent: iris.agentDriver,
              now,
            })}
            view={view}
            onViewChange={(next) => {
              over.onViewChange?.(next);
              setView(next);
            }}
          />
        </ModalStackProvider>
      </EnvironmentContext>
    </QueryClientProvider>
  );
}
