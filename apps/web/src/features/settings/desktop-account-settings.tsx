import type { AccountProvider } from "@sigo/accounts/contract";

import {
  Alert,
  AlertDescription,
  Button,
  cn,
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
import { ComputerIcon, ROW_ACTION_CLASS, STATUS_COLUMN_CLASS } from "../devices/device-views.tsx";
import { useEnvironmentProjection } from "../environment/environment-projection.ts";
import { useLocalClient } from "../environment/use-local-environment.ts";
import { AccountCard } from "./account-card.tsx";

// Account and "My computers" sections of the "Account & devices" settings tab (DeskDevices board): Account and
// "My computers" come from the Account Service (main process holds Bearer), while devices, approval requests,
// and the "Require approval for new devices" toggle come from the local Environment (main process forwards to
// the managed Host daemon) and work even without signing in.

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
  if (minutes < 60) return minutes < 1 ? "Offline" : `Offline ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Offline ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `Offline for ${days} ${days === 1 ? "day" : "days"}`;
}

/** Local scale summary ("2 cores · 14 terminals"), reusing the shared environment projection. */
function useLocalScale() {
  const client = useLocalClient();
  const stream = useEnvironmentProjection(client, true, Boolean(client));
  const directory = stream.projection?.directory;
  if (!directory) return undefined;
  const { cores } = directory;
  // Directory also includes exited terminals; count only live ones.
  const terminals = cores.reduce(
    (sum, core) => sum + core.terminals.filter(({ state }) => state === "live").length,
    0,
  );
  return `${cores.length} ${cores.length === 1 ? "core" : "cores"} · ${terminals} ${terminals === 1 ? "terminal" : "terminals"}`;
}

function describe(environment: Environment, now: number, scale: string | undefined) {
  if (environment.online)
    return {
      status: "Online",
      meta:
        (environment.self && scale) ||
        (environment.latencyMs === null ? "Online" : `Latency ${environment.latencyMs} ms`),
    };
  const { lastSeenAt } = environment;
  return {
    status: lastSeenAt ? offlineFor(lastSeenAt, now) : "Offline",
    meta: lastSeenAt ? `Last online ${day(lastSeenAt)}` : `Linked ${day(environment.linkedAt)}`,
  };
}

function ComputerRow({
  environment,
  now,
  scale,
  onRemove,
}: {
  environment: Environment;
  now: number;
  scale: string | undefined;
  /** Offered only for offline computers other than this one (decision 0103). */
  onRemove: (() => void) | undefined;
}) {
  const { status, meta } = describe(environment, now, scale);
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
      description={meta}
    >
      <span className={STATUS_COLUMN_CLASS}>
        <span
          aria-hidden="true"
          className={cn(
            "size-1.75 flex-none rounded-capsule",
            environment.online ? "bg-status-done" : "border border-fg-subtle",
          )}
        />
        {status}
      </span>
      {onRemove ? (
        <Button
          type="button"
          variant="secondary"
          size="small"
          aria-label={`Remove ${environment.name}`}
          className={ROW_ACTION_CLASS}
          onClick={onRemove}
        >
          Remove
        </Button>
      ) : (
        <span aria-hidden="true" className={ROW_ACTION_CLASS} />
      )}
    </SettingsRow>
  );
}

function Computers() {
  const environments = useDesktopEnvironments(true);
  const scale = useLocalScale();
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
        <div className="flex flex-col items-start gap-2">
          <Alert variant="destructive">
            <AlertDescription>
              Could not load computers on your account. Check your network and try again.
            </AlertDescription>
          </Alert>
          <Button type="button" variant="secondary" onClick={() => void environments.refetch()}>
            Retry
          </Button>
        </div>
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
                scale={scale}
                onRemove={computer && (() => removal.start(computer))}
              />
            );
          })}
        </SettingsGroup>
      )}
      <RemoveComputerDialog removal={removal} />
      <p className="m-0 px-3 text-label text-fg-subtle">
        To add a computer, sign in on it with this account. Without a screen, run{" "}
        <code className="font-mono whitespace-nowrap text-fg-muted">
          sigo computer link --device-code
        </code>
        .
      </p>
    </SettingsSection>
  );
}

function SignedInAccount({
  state,
}: {
  state: Extract<DesktopAccountState, { kind: "signed_in" }>;
}) {
  const signOut = useDesktopSignOut();
  const provider = state.provider && PROVIDER_NAMES[state.provider];
  return (
    <section aria-label="Account" className="flex flex-col gap-2">
      <AccountCard
        name={state.account.name}
        detail={`${provider ? `${provider} sign-in` : state.account.email} · ${state.official ? "official server" : state.server} · terminals and conversations end-to-end encrypted`}
      >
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
        <SettingsGroup role="alert" className="flex-row items-start gap-3 p-3 text-body">
          <svg
            width="14"
            height="14"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
            aria-hidden="true"
            className="mt-0.5 flex-none text-danger"
          >
            <circle cx="8" cy="8" r="6.2" />
            <path d="M8 4.8v3.6M8 11v.1" />
          </svg>
          <span className="min-w-0 flex-1">{linkText(state)}</span>
        </SettingsGroup>
      )}
      {signOut.isError && (
        <Alert variant="destructive">
          <AlertDescription>Failed to sign out. Please try again.</AlertDescription>
        </Alert>
      )}
    </section>
  );
}

/** Account (or sign-in entry) and My computers; devices section follows in SettingsDialog. */
export function AccountSections() {
  const state = useDesktopAccount().data;
  if (!state) return <Skeleton className="h-10 w-full" />;
  if (state.kind !== "signed_in") return <DesktopSignIn state={state} />;
  return (
    <>
      <SignedInAccount state={state} />
      <Computers />
    </>
  );
}
