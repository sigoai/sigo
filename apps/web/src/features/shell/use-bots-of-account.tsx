import { useOwnerAsks } from "@sigo/bots/headless";
import { useMatchRoute, useNavigate, useRouteContext } from "@tanstack/react-router";
import { useState } from "react";

import { botLink, FIRST_BOT_ROUTE } from "../bots/bot-links.ts";
import { useBotsSidebarHidden } from "../bots/bots-api.ts";
import { buildBotsSidebarSection } from "../bots/bots-sidebar.tsx";
import { NewBotDialog } from "../bots/new-bot-dialog.tsx";
import {
  EnvironmentContext,
  environmentSessionForRoute,
  type EnvironmentSession,
} from "../environment/environment-context.ts";
import { useWebAccessState } from "../security/access-scopes.ts";
import { useSidebarBots } from "./sidebar/use-sidebar-bots.ts";

/** The Bots of the account and the way to a new one, also on a page without a computer. */
export function useBotsOfAccount(
  service: URL,
  session: EnvironmentSession | undefined,
  opened: string | undefined,
  connected: readonly string[],
  directory: Parameters<typeof useSidebarBots>[3],
  trusted: readonly string[],
  selectedBotId: string | undefined,
) {
  const navigate = useNavigate();
  const context = useRouteContext({ from: "__root__" });
  const [open, setOpen] = useState(true);
  /** The dialog is open, for one computer when that is asked for. */
  const [creating, setCreating] = useState<{ readonly on: string | undefined }>();
  const { hidden, hide } = useBotsSidebarHidden();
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
  // The one of the open computer, or of the first one that announces it.
  const first = [...firstBots].find(([id]) => id === opened) ?? [...firstBots][0];
  const firstBotOpen = Boolean(useMatchRoute()({ to: FIRST_BOT_ROUTE }));
  const onNewBot = makerId ? () => setCreating({ on: undefined }) : undefined;
  return {
    list: bots,
    localTasks,
    asks,
    onNewBot,
    onNewBotOn: (on: string) => setCreating({ on }),
    section: hidden
      ? undefined
      : buildBotsSidebarSection({
          // The number of a row is what the one list has of this Bot, so nothing is counted here and in Terminals.
          bots: bots.map((bot) =>
            Object.assign({}, bot, {
              needsYouCount: asks.filter(
                (ask) => ask.botId === bot.id && ask.environmentId === bot.environmentId,
              ).length,
            }),
          ),
          firstBot: first && {
            environmentId: first[0],
            bot: first[1],
            selected: firstBotOpen && first[0] === opened,
          },
          status,
          onRetry: retry,
          presenceByEnv,
          unavailable,
          selectedBotId,
          open,
          onOpenChange: setOpen,
          onNewBot,
          onHide: hide,
        }),
    dialog: makerId && reach && (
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
    ),
  };
}
