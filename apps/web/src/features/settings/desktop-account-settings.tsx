import type { AccountProvider } from "@sigo/accounts/contract";

import {
  Alert,
  AlertDescription,
  Button,
  SettingsGroup,
  SettingsRow,
  SettingsSection,
  Skeleton,
} from "../../ui/index.ts";
import {
  removableComputer,
  RemoveComputerDialog,
  useComputerRemoval,
  type RemovableComputer,
} from "../computers/remove-computer.tsx";
import { DesktopSignIn, linkText } from "../desktop/desktop-account.tsx";
import type { DesktopAccountState, DesktopEnvironments } from "../desktop/desktop-workbench.ts";
import {
  useDesktopAccount,
  useDesktopEnvironments,
  useDesktopRemoveEnvironment,
  useDesktopSignOut,
} from "../desktop/use-desktop.ts";
import { DesktopDevices } from "../devices/desktop-devices.tsx";
import { ComputerIcon, QUIET_ACTION_CLASS, StateLine } from "../devices/device-views.tsx";
import { useEnvironmentProjection } from "../environment/environment-projection.ts";
import { useLocalClient } from "../environment/use-local-environment.ts";
import { AccountCard } from "./account-card.tsx";

// Account and devices tab on desktop (DeskDevices, decisions 0143, 0158 and 0159): Account, then "Devices that can
// access this computer", then "My computers". Account and "My computers" come from the Account Service (main process
// holds Bearer), while devices, approval requests, and "Ask before a new device connects" come from the local
// Environment (main process forwards to the managed Host daemon).

const PROVIDER_NAMES: Partial<Record<AccountProvider, string>> = {
  github: "GitHub",
  google: "Google",
  apple: "Apple",
};

type Environment = DesktopEnvironments["environments"][number];

function day(date: Date) {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function offlineFor(since: Date, now: number) {
  const minutes = Math.max(0, Math.floor((now - since.getTime()) / 60_000));
  if (minutes < 60) return minutes < 1 ? "Offline" : `Offline for ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Offline for ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `Offline for ${days} ${days === 1 ? "day" : "days"}`;
}

/** Live terminals on this computer ("14 terminals"), reusing the shared environment projection. */
function useLocalTerminals() {
  const client = useLocalClient();
  const stream = useEnvironmentProjection(client, true, Boolean(client));
  const directory = stream.projection?.directory;
  if (!directory) return undefined;
  // Directory also includes exited terminals; count only live ones.
  const terminals = directory.cores.reduce(
    (sum, core) => sum + core.terminals.filter(({ state }) => state === "live").length,
    0,
  );
  return `${terminals} ${terminals === 1 ? "terminal" : "terminals"}`;
}

/** A computer's second line (decision 0159): state first, then one fact: `Online · 14 terminals`. */
export function computerLine(
  environment: Pick<Environment, "online" | "self" | "latencyMs" | "lastSeenAt" | "linkedAt">,
  now: number,
  terminals: string | undefined,
): string {
  if (environment.online) {
    const fact =
      (environment.self && terminals) ||
      (environment.latencyMs === null ? undefined : `${environment.latencyMs} ms`);
    return fact ? `Online · ${fact}` : "Online";
  }
  const { lastSeenAt } = environment;
  return lastSeenAt ? offlineFor(lastSeenAt, now) : `Offline · linked ${day(environment.linkedAt)}`;
}

function ComputerRow({
  environment,
  now,
  terminals,
  onRemove,
}: {
  environment: Environment;
  now: number;
  terminals: string | undefined;
  /** Offered only for offline computers other than this one (decision 0103). */
  onRemove: (() => void) | undefined;
}) {
  return (
    <SettingsRow
      role="listitem"
      aria-label={environment.name}
      className="gap-3"
      leading={<ComputerIcon />}
      label={
        <span className="flex items-center gap-2">
          <span className="truncate">{environment.name}</span>
          {environment.self && (
            <span className="flex h-4.5 items-center rounded-capsule bg-fill-strong px-1.5 text-caption font-medium text-fg-muted">
              This computer
            </span>
          )}
        </span>
      }
      description={
        <StateLine online={environment.online} hollow>
          {computerLine(environment, now, terminals)}
        </StateLine>
      }
    >
      {onRemove && (
        <Button
          type="button"
          variant="ghost"
          size="small"
          aria-label={`Remove ${environment.name}`}
          aria-haspopup="dialog"
          className={QUIET_ACTION_CLASS}
          onClick={onRemove}
        >
          Remove…
        </Button>
      )}
    </SettingsRow>
  );
}

function Computers() {
  const environments = useDesktopEnvironments(true);
  const terminals = useLocalTerminals();
  const data = environments.data;
  const desktopRemoval = useDesktopRemoveEnvironment();
  const removal = useComputerRemoval(
    desktopRemoval?.remove,
    desktopRemoval?.refresh ?? (() => environments.refetch()),
  );
  const removable = (environment: Environment): RemovableComputer | undefined =>
    desktopRemoval && removableComputer(environment);
  return (
    <SettingsSection
      title="My computers"
      description={
        data &&
        `${data.environments.length} of ${data.quota} · phones and browsers don't use a slot`
      }
    >
      {environments.isPending && <Skeleton className="h-15.5 w-full" />}
      {!data && environments.isError && (
        <SettingsGroup role="alert">
          <SettingsRow
            label={<span className="text-danger">Couldn't load your computers</span>}
            description="Check your network, then try again"
          >
            <Button
              type="button"
              variant="secondary"
              size="small"
              onClick={() => void environments.refetch()}
            >
              Try again
            </Button>
          </SettingsRow>
        </SettingsGroup>
      )}
      {data && (
        <SettingsGroup role="list" className="text-body">
          {data.environments.map((environment) => {
            const computer = removable(environment);
            return (
              <ComputerRow
                key={environment.id}
                environment={environment}
                now={environments.dataUpdatedAt}
                terminals={terminals}
                onRemove={computer && (() => removal.start(computer))}
              />
            );
          })}
        </SettingsGroup>
      )}
      <RemoveComputerDialog removal={removal} />
      <p className="m-0 text-label text-fg-subtle">
        Add a computer by signing in on it. Without a screen, run{" "}
        <code className="font-mono whitespace-nowrap text-fg-muted">
          sigo computer link --device-code
        </code>
      </p>
    </SettingsSection>
  );
}

/** The account line (decision 0159): how you signed in, which server, and that it is end-to-end encrypted. */
export function accountLine(
  state: Pick<
    Extract<DesktopAccountState, { kind: "signed_in" }>,
    "provider" | "account" | "official" | "server"
  >,
): string {
  const provider = state.provider && PROVIDER_NAMES[state.provider];
  return `${provider || state.account.email} · ${state.official ? "official server" : state.server} · end-to-end encrypted`;
}

function SignedInAccount({
  state,
}: {
  state: Extract<DesktopAccountState, { kind: "signed_in" }>;
}) {
  const signOut = useDesktopSignOut();
  return (
    <SettingsSection title="Account">
      <AccountCard name={state.account.name} detail={accountLine(state)}>
        <Button
          type="button"
          variant="secondary"
          size="small"
          loading={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          Sign out
        </Button>
      </AccountCard>
      {state.link !== "linked" && (
        <SettingsGroup role="alert">
          <SettingsRow
            leading={
              <svg
                width="14"
                height="14"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                aria-hidden="true"
                className="flex-none text-danger"
              >
                <circle cx="8" cy="8" r="6.2" />
                <path d="M8 4.8v3.6M8 11v.1" />
              </svg>
            }
            label={<span className="font-normal">{linkText(state)}</span>}
          />
        </SettingsGroup>
      )}
      {signOut.isError && (
        <Alert variant="destructive">
          <AlertDescription>Couldn't sign out. Try again</AlertDescription>
        </Alert>
      )}
    </SettingsSection>
  );
}

/**
 * Account and devices on desktop: the sign-in entry when signed out; otherwise Account, then "Devices that can access
 * this computer", then "My computers" (DeskDevices order). Devices need an account, so they wait for sign-in (decision 0080).
 */
export function AccountSections() {
  const state = useDesktopAccount().data;
  if (!state) return <Skeleton className="h-10 w-full" />;
  if (state.kind !== "signed_in") return <DesktopSignIn state={state} />;
  return (
    <>
      <SignedInAccount state={state} />
      <DesktopDevices />
      <Computers />
    </>
  );
}
