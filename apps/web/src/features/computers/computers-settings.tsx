import { isDevelopmentEnvironment, type AccountEnvironments } from "@sigo/relay/contract";
import { ChevronRight, Laptop } from "lucide-react";
import { useState } from "react";

import { Button, SettingsGroup, SettingsRow, SettingsSection, Skeleton } from "../../ui/index.ts";
import { useBrowserAccountEnvironments } from "../account/account-session.ts";
import { ComputerDevices } from "../devices/computer-devices.tsx";
import { useAccountInbox } from "../inbox/account-inbox.ts";
import { SettingsBody, SettingsHeader } from "../settings/settings-header.tsx";
import { DevicesMenu } from "./add-server.tsx";
import { computerState } from "./offline-for.ts";
import { removableComputer, RemoveComputerDialog } from "./remove-computer.tsx";
import { useAccountComputerRemoval } from "./use-account-computer-removal.ts";

type Computer = AccountEnvironments["environments"][number];

function ComputerGroup({
  title,
  computers,
  now,
  quota,
  onOpen,
}: {
  title: string;
  computers: readonly Computer[];
  now: number;
  quota?: string;
  onOpen: (id: string) => void;
}) {
  const { devices } = useAccountInbox();
  return (
    <SettingsSection
      aria-label={title}
      title={title}
      actions={quota && <span className="text-label text-fg-subtle">{quota}</span>}
      className="gap-0.5 [&_h2]:text-label [&_h2]:font-normal [&_h2]:text-fg-subtle"
    >
      <SettingsGroup role="list" aria-label={title}>
        {computers.map((computer) => (
          <div
            key={computer.id}
            role="listitem"
            aria-label={computer.name}
            className="not-first:border-t not-first:border-line-hair"
          >
            <button
              type="button"
              className="flex min-h-10 w-full items-center gap-3.5 text-left text-body hover:bg-fill-hover"
              aria-label={computer.name}
              aria-description={
                devices.some(({ environmentId }) => environmentId === computer.id)
                  ? "A device waits for you"
                  : undefined
              }
              onClick={() => onOpen(computer.id)}
            >
              <Laptop aria-hidden="true" className="size-4 flex-none text-fg-subtle" />
              <span className="min-w-0 flex-1 truncate">{computer.name}</span>
              {devices.some(({ environmentId }) => environmentId === computer.id) && (
                <span
                  role="img"
                  aria-label="A device waits for you"
                  className="size-1.5 rounded-capsule bg-status-attention"
                />
              )}
              <span className="text-fg-subtle">{computerState(computer, now)}</span>
              <ChevronRight aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
            </button>
          </div>
        ))}
      </SettingsGroup>
    </SettingsSection>
  );
}

function OfflineComputer({ computer, service }: { computer: Computer; service: URL }) {
  const removal = useAccountComputerRemoval(service);
  const removable = removableComputer(computer);
  return (
    <>
      <p className="m-0 text-label text-fg-subtle">
        {computer.name} is offline. Its phones and browsers show here when it is back.
      </p>
      {removable && (
        <SettingsRow label="Remove it from your account" className="border-0">
          <Button
            type="button"
            variant="ghost"
            size="small"
            onClick={() => removal.start(removable)}
          >
            Remove…
          </Button>
        </SettingsRow>
      )}
      <RemoveComputerDialog removal={removal} />
    </>
  );
}

export function ComputersSettings({ service }: { service: URL }) {
  const list = useBrowserAccountEnvironments(service);
  const [selected, select] = useState<string>();
  const computer = list.data?.environments.find(({ id }) => id === selected);
  if (computer) {
    return (
      <>
        <SettingsHeader
          title={computer.name}
          back={{ name: "Devices", onClick: () => select(undefined) }}
        />
        <SettingsBody>
          {computer.online ? (
            <ComputerDevices
              key={computer.id}
              service={service}
              environmentId={computer.id}
              name={computer.name}
              cloud={computer.origin?.kind === "cloud"}
            />
          ) : (
            <OfflineComputer key={computer.id} computer={computer} service={service} />
          )}
        </SettingsBody>
      </>
    );
  }
  const environments = list.data?.environments ?? [];
  const computers = environments.filter((item) => !isDevelopmentEnvironment(item));
  const development = environments.filter(isDevelopmentEnvironment);
  return (
    <>
      <SettingsHeader title="Devices">
        <DevicesMenu service={service} />
      </SettingsHeader>
      <SettingsBody>
        {list.isPending && <Skeleton className="h-15.5 w-full" />}
        {list.isError && (
          <SettingsGroup role="alert">
            <SettingsRow
              label={<span className="text-danger">Couldn't load your computers</span>}
              description="Check your network, then try again"
            >
              <Button
                type="button"
                variant="secondary"
                size="small"
                onClick={() => void list.refetch()}
              >
                Try again
              </Button>
            </SettingsRow>
          </SettingsGroup>
        )}
        {list.data && (
          <ComputerGroup
            title="Computers"
            computers={computers}
            quota={`${environments.length} of ${list.data.quota}`}
            now={list.dataUpdatedAt}
            onOpen={select}
          />
        )}
        {development.length > 0 && (
          <ComputerGroup
            title="Development"
            computers={development}
            now={list.dataUpdatedAt}
            onOpen={select}
          />
        )}
      </SettingsBody>
    </>
  );
}
