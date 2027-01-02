import type { AccountEnvironments } from "@sigo/relay/contract";
import { useWorkspaces, type WorkspacesApi } from "@sigo/workspaces/headless";
import { useQuery, useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi, Navigate } from "@tanstack/react-router";
import { useState } from "react";

import { accountEnvironmentsQuery, accountSessionQuery } from "../account/account-session.ts";
import { MissingService, AccountUnreachable } from "../account/account-states.tsx";
import { selectedService } from "../account/service-choice.ts";
import { useAccountInbox } from "../inbox/account-inbox.ts";
import { useWorkspacesApi } from "../workspaces/workspaces-api.ts";
import { pageLink } from "../workspaces/workspaces-links.ts";
import { FirstUse } from "./first-use.tsx";
import { OpeningComputer } from "./opening-computer.tsx";
import { shownComputers } from "./workbench-computers.ts";

// Page for the `/` route: First use inside the Web shell.

const route = getRouteApi("/_shell/");

export function ComputersHome() {
  const service = selectedService(route.useSearch());
  if (!service) return <MissingService />;
  return <SignedInHome service={service} />;
}

function SignedInHome({ service }: { service: URL }) {
  const session = useSuspenseQuery(accountSessionQuery(service)).data;
  if (!session) return null;
  return <Entry service={service} name={session.user.name} />;
}

function Entry({ service, name }: { service: URL; name: string }) {
  const [chosen, choose] = useState<AccountEnvironments["environments"][number]>();
  const list = useQuery(accountEnvironmentsQuery(service));
  const { keyRead, inboxes, keyed, trusted } = useAccountInbox();
  const api = useWorkspacesApi();
  if (chosen) return <OpeningComputer computer={chosen} onBack={() => choose(undefined)} />;
  if (list.isError || keyRead === "failed")
    return (
      <AccountUnreachable
        onRetry={() => {
          void list.refetch();
        }}
      />
    );
  if (!list.data || keyRead === "loading" || !api) return null;
  const computers = shownComputers(list.data.environments);
  if (inboxes.length !== computers.length) return null;
  // A browser key only permits a silent attempt. Wait for an answer from each online
  // computer before choosing one, even when there is an old display copy.
  const cloud = new Set(
    computers.filter(({ origin }) => origin?.kind === "cloud").map(({ id }) => id),
  );
  const available = inboxes.filter(({ computer }) => !cloud.has(computer.id));
  if (
    available.some(
      ({ computer, connected, refused, failure }) =>
        computer.online && keyed.includes(computer.id) && !connected && !refused && !failure,
    )
  )
    return null;
  const latest = available
    .filter(({ computer }) => trusted.includes(computer.id))
    .toSorted(
      (a, b) =>
        Number(b.connected && b.computer.online) - Number(a.connected && a.computer.online) ||
        (b.computer.lastSeenAt?.getTime() ?? 0) - (a.computer.lastSeenAt?.getTime() ?? 0),
    )[0];
  if (latest) return <OpeningComputer key={latest.computer.id} computer={latest.computer} />;
  return <NextPlace name={name} computers={computers} api={api} onChoose={choose} />;
}

function NextPlace({
  name,
  computers,
  api,
  onChoose,
}: {
  name: string;
  computers: AccountEnvironments["environments"];
  api: WorkspacesApi;
  onChoose: (computer: AccountEnvironments["environments"][number]) => void;
}) {
  const { settings } = route.useSearch();
  const workspaces = useWorkspaces(api);
  if (workspaces.isError) return <AccountUnreachable onRetry={() => void workspaces.refetch()} />;
  if (!workspaces.data) return null;
  const first = workspaces.data[0];
  if (first)
    return <Navigate {...pageLink({ kind: "tasks", address: first.address, settings })} replace />;
  return <FirstUse name={name} computers={computers} onChoose={onChoose} />;
}
