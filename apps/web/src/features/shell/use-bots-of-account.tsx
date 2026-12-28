import type { BotSummary } from "@sigo/bots/contract";
import { useBotWork, useOwnerAsks } from "@sigo/bots/headless";
import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useState } from "react";

import { botLink } from "../bots/bot-links.ts";
import { DeleteBotDialog } from "../bots/delete-bot-dialog.tsx";
import { NewBotDialog } from "../bots/new-bot-dialog.tsx";
import {
  EnvironmentContext,
  environmentSessionForRoute,
  type EnvironmentSession,
} from "../environment/environment-context.ts";
import { useWebAccessState } from "../security/access-scopes.ts";
import type { AccountBotList } from "./sidebar/bots-list.tsx";
import { useSidebarBots } from "./sidebar/use-sidebar-bots.ts";

/** The Bots of the account and the way to a new one, also on a page without a computer. */
export function useBotsOfAccount(
  service: URL,
  session: EnvironmentSession | undefined,
  opened: string | undefined,
  connected: readonly string[],
  directory: Parameters<typeof useSidebarBots>[3],
  trusted: readonly string[],
  /** The Bot in front. */
  selectedBotId: string | undefined,
) {
  const navigate = useNavigate();
  const context = useRouteContext({ from: "__root__" });
  /** The dialog is open, for one computer when that is asked for. */
  const [creating, setCreating] = useState<{ readonly on: string | undefined }>();
  const [deleting, setDeleting] = useState<BotSummary>();
  const { computers } = directory;
  const maker =
    computers?.find(({ id }) => id === creating?.on) ??
    computers?.find(({ id }) => id === opened) ??
    computers?.find(({ id, online }) => online && trusted.includes(id));
  const makerId = creating?.on ?? opened ?? maker?.id;
  const anyId = makerId ?? computers?.[0]?.id;
  const reach = useWebAccessState(() =>
    anyId ? environmentSessionForRoute(context, service, anyId) : undefined,
  );
  const {
    bots,
    firstBots,
    localTasks,
    targets,
    catalogs,
    presenceByEnv,
    unavailable,
    status,
    retry,
  } = useSidebarBots(session ?? reach, opened, connected, directory);
  const asks = useOwnerAsks(targets, { catalogs, localTasks });
  const work = useBotWork(targets, { catalogs });
  // The one of the open computer, or of the first one that announces it.
  const first = [...firstBots].find(([id]) => id === opened) ?? [...firstBots][0];
  const onNewBot = makerId ? () => setCreating({ on: undefined }) : undefined;
  const list: AccountBotList = {
    bots,
    firstBot: first && { environmentId: first[0], bot: first[1] },
    asks,
    work,
    ownTasks: localTasks.filter(({ botId }) => botId === ""),
    presenceByEnv,
    unavailable,
    status,
    retry,
    onNewBot,
    onDelete: setDeleting,
  };
  const deletedOn = deleting && targets.find((it) => it.environmentId === deleting.environmentId);
  return {
    list,
    onNewBotOn: (on: string) => setCreating({ on }),
    dialog: (
      <>
        {deleting && deletedOn && (
          <DeleteBotDialog
            key={deleting.id}
            bot={deleting}
            target={deletedOn}
            onClose={() => setDeleting(undefined)}
            onDeleted={() => {
              setDeleting(undefined);
              if (deleting.id === selectedBotId) void navigate({ to: "/", search: {} });
            }}
          />
        )}
        {makerId && reach && (
          <EnvironmentContext value={reach}>
            <NewBotDialog
              key={makerId}
              open={creating !== undefined}
              onOpenChange={(open) => setCreating(open ? { on: undefined } : undefined)}
              environmentId={makerId}
              computerName={maker?.name ?? "This computer"}
              localOnline={maker?.online ?? true}
              onCreated={(bot) => {
                setCreating(undefined);
                void navigate(botLink(bot.environmentId, bot.id));
              }}
            />
          </EnvironmentContext>
        )}
      </>
    ),
  };
}
