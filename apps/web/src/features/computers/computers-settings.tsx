import { isDevelopmentEnvironment, type AccountEnvironments } from "@sigo/relay/contract";
import { Ellipsis } from "lucide-react";

import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import { LaptopIcon } from "../account/account-chrome.tsx";
import { useBrowserAccountEnvironments } from "../account/account-session.ts";
import { offlineState } from "./offline-for.ts";
import {
  removableComputer,
  RemoveComputerDialog,
  type ComputerRemoval,
} from "./remove-computer.tsx";
import { useAccountComputerRemoval } from "./use-account-computer-removal.ts";

// `Computers` and `Development` of the Devices page (DeskDevices board, decision 0185). This is the only place where a
// release build shows development instances.

type Computer = AccountEnvironments["environments"][number];

function ComputerRow({
  computer,
  now,
  removal,
}: {
  computer: Computer;
  now: number;
  removal: ComputerRemoval;
}) {
  const removable = removableComputer(computer);
  return (
    <SettingsRow
      role="listitem"
      aria-label={computer.name}
      className="gap-3"
      leading={<LaptopIcon className="text-fg-muted" />}
      label={<span className="block truncate">{computer.name}</span>}
    >
      {!computer.online && (
        <span className="text-body text-fg-subtle">{offlineState(computer.lastSeenAt, now)}</span>
      )}
      {removable && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="small"
              iconOnly
              aria-label={`More for ${computer.name}`}
            >
              <Ellipsis aria-hidden="true" className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => removal.start(removable)}>Remove…</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </SettingsRow>
  );
}

function ComputerGroup({
  title,
  computers,
  ...row
}: {
  title: string;
  computers: readonly Computer[];
  now: number;
  removal: ComputerRemoval;
}) {
  return (
    <SettingsSection title={title}>
      <SettingsGroup role="list" aria-label={title}>
        {computers.map((computer) => (
          <ComputerRow key={computer.id} computer={computer} {...row} />
        ))}
      </SettingsGroup>
    </SettingsSection>
  );
}

export function ComputersSettings({ service }: { service: URL }) {
  const list = useBrowserAccountEnvironments(service);
  const removal = useAccountComputerRemoval(service);
  if (list.isPending) return <Skeleton className="h-15.5 w-full" />;
  if (!list.data)
    return (
      <SettingsSection title="Computers">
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
      </SettingsSection>
    );
  const { environments } = list.data;
  const computers = environments.filter((computer) => !isDevelopmentEnvironment(computer));
  const development = environments.filter(isDevelopmentEnvironment);
  const row = { now: list.dataUpdatedAt, removal };
  return (
    <>
      {computers.length > 0 && <ComputerGroup title="Computers" computers={computers} {...row} />}
      {development.length > 0 && (
        <ComputerGroup title="Development" computers={development} {...row} />
      )}
      <RemoveComputerDialog removal={removal} />
    </>
  );
}
