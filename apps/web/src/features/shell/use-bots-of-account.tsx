import { useNavigate, useRouteContext } from "@tanstack/react-router";
import { useState } from "react";

import { botLink } from "../bots/bot-links.ts";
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
  directory: Parameters<typeof useSidebarBots>[2],
  trusted: readonly string[],
  selectedBotId: string | undefined,
  shownId: string | undefined,
) {
  const navigate = useNavigate();
  const context = useRouteContext({ from: "__root__" });
  const [open, setOpen] = useState(true);
  /** The dialog is open, for one computer when that is asked for. */
  const [creating, setCreating] = useState<{ readonly on: string | undefined }>();
  const { all, bots: hidden, hide, show } = useBotsSidebarHidden();
  const { computers } = directory;
  const maker =
    computers?.find(({ id }) => id === creating?.on) ??
    computers?.find(({ id }) => id === (shownId ?? opened)) ??
    computers?.find(
      ({ id, online, origin }) => online && origin?.kind !== "cloud" && trusted.includes(id),
    );
  const makerId = creating?.on ?? maker?.id;
  const anyId = makerId ?? computers?.[0]?.id;
  const reach = useWebAccessState(() =>
    anyId ? environmentSessionForRoute(context, service, anyId) : undefined,
  );
  const { bots, localTasks, presenceByEnv, unavailable, status, retry } = useSidebarBots(
    session ?? reach,
    opened,
    directory,
  );
  // An offline computer can still offer the Cloud choice to an enrolled browser.
  const canCreate =
    makerId && (trusted.includes(makerId) || (maker?.online === false && trusted.length > 0));
  const onNewBot = canCreate ? () => setCreating({ on: undefined }) : undefined;
  return {
    list: bots,
    localTasks,
    onNewBot,
    onNewBotOn: (on: string) => setCreating({ on }),
    section: all
      ? undefined
      : buildBotsSidebarSection({
          bots: bots.filter(
            ({ environmentId, id }) =>
              (!shownId || environmentId === shownId) && !hidden.includes(`${environmentId}:${id}`),
          ),
          status,
          onRetry: retry,
          presenceByEnv,
          unavailable: unavailable.filter(
            ({ environmentId }) => !shownId || environmentId === shownId,
          ),
          selectedBotId,
          open,
          onOpenChange: setOpen,
          onNewBot,
          onHide: hide,
          onShow: hidden.length > 0 ? show : undefined,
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
