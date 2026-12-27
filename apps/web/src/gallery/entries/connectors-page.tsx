import type { ListConnectorsResponse } from "@sigo/connectors/contract";
import {
  disconnectLeftover,
  listConnectionRows,
  listConnectionUses,
} from "@sigo/connectors/headless";
import { createRootRoute, createRouter, RouterContextProvider } from "@tanstack/react-router";
import type { ReactNode } from "react";

import { InDialog } from "../../features/connectors/dialog/step-frame.tsx";
import {
  ComputerGroup,
  type ComputerReading,
  type UsedConnection,
} from "../../features/connectors/settings/computer-group.tsx";
import {
  ConnectorsEmpty,
  ConnectorsFailed,
  ConnectorsLoading,
  ConnectorsPageFrame,
  LeftoverNote,
  type ConnectorBot,
} from "../../features/connectors/settings/connectors-page-view.tsx";
import { DisconnectQuestion } from "../../features/connectors/settings/disconnect-dialog.tsx";
import type { GalleryGroup } from "../entry.ts";
import { settingsSample } from "../fixtures-connectors.ts";
import { GalleryState } from "../gallery-frame.tsx";

// DeskConnectors (decision 0218, SIGO-1364): the page of Settings and its question, in each state.

const noop = () => undefined;
const router = createRouter({ routeTree: createRootRoute() });

const bot = (
  id: string,
  environmentId: string,
  name: string,
  seed: number,
  tone: ConnectorBot["avatar"]["tone"],
): ConnectorBot => ({ id, environmentId, name, avatar: { seed, tone } });
const BOTS = [
  bot("bot_iris", "macbook", "Iris", 3, 1),
  bot("bot_on_call", "mini", "Sentry on-call", 7, 3),
  bot("bot_acceptance", "macbook", "PR acceptance", 9, 2),
  bot("bot_nova", "macbook", "Nova", 5, 5),
];
const BOTS_BY_ID = new Map(BOTS.map((item) => [item.id, item]));

function used(data: ListConnectorsResponse, without?: string): readonly UsedConnection[] {
  return listConnectionRows(data)
    .filter(({ connection }) => connection.id !== without)
    .map((row) => ({ row, uses: listConnectionUses(data, row.connection.id) }));
}

const SAMPLE = settingsSample(false);
const BROKEN = settingsSample(true);

function Page({ children }: { readonly children: ReactNode }) {
  return (
    <div className="w-128 max-w-full bg-surface-pane">
      <ConnectorsPageFrame>{children}</ConnectorsPageFrame>
    </div>
  );
}

function Group({
  name,
  connections,
  reading = "ready",
}: {
  readonly name: string;
  readonly connections: readonly UsedConnection[] | undefined;
  readonly reading?: ComputerReading;
}) {
  return (
    <ComputerGroup
      environmentId={name}
      name={name}
      reading={reading}
      connections={connections}
      bots={BOTS_BY_ID}
      onTryAgain={noop}
      onReconnect={noop}
      onReview={noop}
      onDisconnect={noop}
    />
  );
}

function Question({ id, busy = false }: { readonly id: string; readonly busy?: boolean }) {
  const found = used(SAMPLE.macbook).find(({ row }) => row.connection.id === id);
  if (!found) throw new Error(`No sample connection ${id}.`);
  return (
    <div className="w-100 rounded-panel bg-surface-popover p-6 ring-1 ring-line-hair">
      <InDialog value={false}>
        <DisconnectQuestion
          {...found}
          computerName="MacBook Pro"
          bots={BOTS_BY_ID}
          busy={busy}
          onConfirm={noop}
        />
      </InDialog>
    </div>
  );
}

function ConnectorsPageGallery() {
  return (
    <RouterContextProvider router={router}>
      <div className="flex flex-col gap-6">
        <GalleryState title="Two computers" code="view=list">
          <Page>
            <Group name="MacBook Pro" connections={used(SAMPLE.macbook)} />
            <Group name="Mac mini" connections={used(SAMPLE.mini)} />
          </Page>
        </GalleryState>
        <GalleryState title="Expired, Changed, and an offline computer" code="view=broken">
          <Page>
            <Group name="MacBook Pro" connections={used(BROKEN.macbook)} />
            <Group name="Mac mini" connections={used(BROKEN.mini)} reading="offline" />
          </Page>
        </GalleryState>
        <GalleryState title="None yet" code="view=empty">
          <Page>
            <ConnectorsEmpty
              bots={BOTS.slice(0, 3).map((item) =>
                Object.assign({}, item, {
                  computerName: item.environmentId === "mini" ? "Mac mini" : "MacBook Pro",
                }),
              )}
            />
          </Page>
        </GalleryState>
        <GalleryState title="Loading" code="view=loading">
          <Page>
            <ConnectorsLoading slow={false} onTryAgain={noop} />
          </Page>
        </GalleryState>
        <GalleryState title="Loading for too long" code="view=slow">
          <Page>
            <ConnectorsLoading slow onTryAgain={noop} />
          </Page>
        </GalleryState>
        <GalleryState title="Could not be loaded" code="view=error">
          <Page>
            <ConnectorsFailed onTryAgain={noop} />
          </Page>
        </GalleryState>
        <GalleryState title="Something is left to do" code="view=notConfirmed">
          <Page>
            <LeftoverNote
              {...disconnectLeftover("Linear", "MacBook Pro", {
                message:
                  "Linear did not confirm that the sign-in ended. To be sure, remove Sigo in the settings of Linear.",
                url: "https://linear.app/settings",
              })}
              service="Linear"
              onDismiss={noop}
            />
            <Group name="MacBook Pro" connections={used(SAMPLE.macbook, "conn_linear")} />
            <Group name="Mac mini" connections={used(SAMPLE.mini)} />
          </Page>
        </GalleryState>
        <GalleryState title="Computers without rows" code="closed, failed, loading, none">
          <Page>
            <Group name="Office" connections={undefined} reading="closed" />
            <Group name="Studio" connections={undefined} reading="failed" />
            <Group name="Tokyo" connections={undefined} reading="loading" />
            <Group name="Spare" connections={[]} />
          </Page>
        </GalleryState>
        <GalleryState title="Disconnect" code="view=disconnect">
          <Question id="conn_linear" />
        </GalleryState>
        <GalleryState title="Disconnecting" code="view=disconnecting">
          <Question id="conn_linear" busy />
        </GalleryState>
        <GalleryState title="Disconnect what no Bot uses" code="view=disconnectUnused">
          <Question id="conn_vercel" />
        </GalleryState>
      </div>
    </RouterContextProvider>
  );
}

export const connectorsPageEntries = {
  "connectors-page": { covers: [], render: ConnectorsPageGallery },
} satisfies GalleryGroup;
