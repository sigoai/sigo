import { connectorsQueryOptions } from "@sigo/connectors/headless";
import { useQueries } from "@tanstack/react-query";
import { useRef, useState } from "react";

import {
  useBrowserAccountEnvironments,
  useBrowserAccountSession,
} from "../../account/account-session.ts";
import { useAccountBots } from "../../bots/bots-api.ts";
import { shownComputers } from "../../computers/workbench-computers.ts";
import { computerClient, environmentKey } from "../../environment/environment-api.ts";
import {
  EnvironmentContext,
  resolveEnvironmentSession,
  useEnvironmentContext,
  useOptionalEnvironmentContext,
} from "../../environment/environment-context.ts";
import { useTrustedComputers } from "../../environment/trusted-computers.ts";
import { ComputerConnectors, type Leftover } from "./computer-connectors.tsx";
import type { ComputerReading } from "./computer-group.tsx";
import {
  ConnectorsEmpty,
  ConnectorsFailed,
  ConnectorsLoading,
  ConnectorsPageFrame,
  LeftoverNote,
} from "./connectors-page-view.tsx";

interface ListedComputer {
  readonly environmentId: string;
  readonly name: string;
  readonly online: boolean;
  /** This browser may read it without a question on that computer. */
  readonly open: boolean;
}

/**
 * `Connectors` in Settings (DeskConnectors board, decision 0218): what each computer of the account
 * is signed in to, who uses it, and where a sign-in is ended.
 */
export function ConnectorsSettingsPage({ service }: { readonly service: URL }) {
  const list = useBrowserAccountEnvironments(service);
  const accountId = useBrowserAccountSession(service).data?.user.id ?? "";
  const inFront = useOptionalEnvironmentContext();
  const { ids: trusted } = useTrustedComputers(service, accountId, inFront?.environmentId);
  // Connections of a Cloud computer are not part of decision 0218.
  const computers = shownComputers(list.data?.environments ?? [])
    .filter(({ origin }) => origin?.kind !== "cloud")
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map(({ id, name, online }): ListedComputer => ({
      environmentId: id,
      name,
      online,
      open: id === inFront?.environmentId || trusted.includes(id),
    }));
  const refreshList = () => void list.refetch();
  const [first] = computers;
  const session =
    inFront ??
    (first && resolveEnvironmentSession({ service, environmentId: first.environmentId }));

  if (!list.data)
    return (
      <ConnectorsPageFrame>
        {list.isError ? (
          <ConnectorsFailed onTryAgain={refreshList} />
        ) : (
          <ConnectorsLoading onTryAgain={refreshList} />
        )}
      </ConnectorsPageFrame>
    );
  if (!session)
    return (
      <ConnectorsPageFrame>
        <ConnectorsEmpty bots={[]} />
      </ConnectorsPageFrame>
    );
  return (
    <EnvironmentContext value={session}>
      <ConnectorsOfComputers computers={computers} onRefreshList={refreshList} />
    </EnvironmentContext>
  );
}

function ConnectorsOfComputers({
  computers,
  onRefreshList,
}: {
  readonly computers: readonly ListedComputer[];
  readonly onRefreshList: () => void;
}) {
  const session = useEnvironmentContext();
  const page = useRef<HTMLDivElement>(null);
  const [leftover, setLeftover] = useState<Leftover>();
  const [said, setSaid] = useState("");
  const reads = useQueries({
    queries: computers.map(({ environmentId, online, open }) => {
      const { target, rpc } = computerClient(session, environmentId);
      return connectorsQueryOptions(environmentKey(target), rpc, online && open);
    }),
  });
  // The sidebar keeps the Bots of every computer current.
  const { bots } = useAccountBots(
    computers.map(({ environmentId }) => environmentId),
    computers.map(({ environmentId, name, online }) => ({ environmentId, name, offline: !online })),
    false,
  );
  const groups = computers.map((computer, index) => {
    const read = reads[index];
    let reading: ComputerReading = "ready";
    if (!computer.online) reading = "offline";
    else if (!computer.open) reading = "closed";
    else if (read?.isError) reading = "failed";
    else if (!read?.data) reading = "loading";
    return { ...computer, reading, read };
  });
  const answered = groups.some(({ read }) => read?.data !== undefined);
  const all = (...readings: readonly ComputerReading[]) =>
    groups.length > 0 && groups.every(({ reading }) => readings.includes(reading));

  function refreshAll() {
    onRefreshList();
    for (const { online, open, read } of groups) if (online && open) void read?.refetch();
  }

  function content() {
    if (!answered && all("loading")) return <ConnectorsLoading onTryAgain={refreshAll} />;
    if (!answered && all("failed")) return <ConnectorsFailed onTryAgain={refreshAll} />;
    if (groups.every(({ reading, read }) => reading === "ready" && !read?.data?.connections.length))
      return (
        <ConnectorsEmpty
          bots={bots.map((bot) => ({
            ...bot,
            computerName:
              computers.find(({ environmentId }) => environmentId === bot.environmentId)?.name ??
              "",
          }))}
        />
      );
    return groups.map(({ environmentId, name, reading, read }) => (
      <ComputerConnectors
        key={environmentId}
        environmentId={environmentId}
        name={name}
        reading={reading}
        bots={
          new Map(
            bots
              .filter((bot) => bot.environmentId === environmentId)
              .map((bot) => [bot.id, bot] as const),
          )
        }
        onTryAgain={() => {
          onRefreshList();
          if (reading === "failed") void read?.refetch();
        }}
        onDisconnected={setLeftover}
        onSaid={setSaid}
        onFocusLost={() => page.current?.focus()}
      />
    ));
  }

  return (
    <ConnectorsPageFrame rootRef={page}>
      {leftover && <LeftoverNote {...leftover} onDismiss={() => setLeftover(undefined)} />}
      {content()}
      <p role="status" className="sr-only">
        {said}
      </p>
    </ConnectorsPageFrame>
  );
}
