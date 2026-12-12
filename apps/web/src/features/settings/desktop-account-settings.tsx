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
import { useEnvironmentProjection } from "../environment/environment-projection.ts";
import { useLocalClient } from "../environment/use-local-environment.ts";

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
      className="gap-3.5"
      leading={
        <span
          aria-hidden="true"
          className={cn(
            "block size-1.75 rounded-capsule",
            environment.online ? "bg-status-done" : "border border-fg-subtle",
          )}
        />
      }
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
      <span className="text-body-sm text-fg-muted">{status}</span>
      {onRemove && (
        <Button
          type="button"
          variant="secondary"
          size="small"
          aria-label={`Remove ${environment.name}`}
          onClick={onRemove}
        >
          Remove
        </Button>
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
      actions={
        data && (
          <span className="pr-3 text-body-sm text-fg-subtle">
            {data.environments.length} / {data.quota} computers · phones and browsers don't use up a
            slot
          </span>
        )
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
      <p className="m-0 px-3 text-body-sm text-fg-subtle">
        Install Sigo on another computer and sign in to the same account, and it appears here
        automatically. Servers without a GUI run{" "}
        <code className="font-mono text-fg-muted">sigo computer link --device-code</code>.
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
      <SettingsGroup className="flex-row flex-wrap items-center gap-3.5 p-panel-p">
        <span
          aria-hidden="true"
          className="grid size-10 flex-none place-items-center rounded-capsule bg-fill-strong text-title font-semibold text-fg"
        >
          {state.account.name.slice(0, 1).toUpperCase()}
        </span>
        <span className="flex min-w-50 flex-1 flex-col gap-0.5">
          <span className="text-title font-semibold">{state.account.name}</span>
          <span className="text-body-sm text-fg-muted">
            {provider ? `${provider} sign-in` : state.account.email} ·{" "}
            {state.official ? "official server" : state.server} · end-to-end encrypted
          </span>
        </span>
        <Button
          type="button"
          variant="secondary"
          size="small"
          loading={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          Sign out
        </Button>
      </SettingsGroup>
      {state.link !== "linked" && (
        <Alert variant="destructive">
          <AlertDescription>{linkText(state)}</AlertDescription>
        </Alert>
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
