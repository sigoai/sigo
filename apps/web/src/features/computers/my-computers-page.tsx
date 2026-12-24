import { useRefreshAccountEnvironments } from "@sigo/accounts/headless";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { useSuspenseQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { Alert, AlertDescription, Button, cn } from "../../ui/index.ts";
import { AccountSessionExpired, removeAccountEnvironment } from "../account/account-api.ts";
import { LaptopIcon } from "../account/account-chrome.tsx";
import { DeleteAccountSection } from "../account/account-deletion.tsx";
import { accountEnvironmentsQuery } from "../account/account-session.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import { ExplainerEntry } from "../explainers/explainer-entry.tsx";
import { useAccountWorkspaceInbox } from "../workspaces/workspace-inbox-items.tsx";
import { offlineFor } from "./offline-for.ts";
import { removableComputer, RemoveComputerDialog, useComputerRemoval } from "./remove-computer.tsx";

// "My computers" (route `/`): WebEnvironments design board (ADR-0087 §6).
// Lists linked Computers with online status, latency, and last-seen time from the Relay.
// An online computer opens its terminals in this browser, Observing; typing needs Desktop or Mobile.
// Offline computers offer "Remove" behind a confirm dialog (decision 0103).

type Environment = AccountEnvironments["environments"][0];

function day(date: Date) {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function describe(environment: Environment, now: number) {
  if (environment.online)
    return {
      status: environment.latencyMs === null ? "Online" : `Online · ${environment.latencyMs} ms`,
      meta: `Linked ${day(environment.linkedAt)}`,
    };
  const { lastSeenAt } = environment;
  return {
    status: lastSeenAt ? offlineFor(lastSeenAt, now) : "Offline",
    meta: lastSeenAt
      ? `Computer off or Sigo not running · last online ${day(lastSeenAt)}`
      : `Computer off or Sigo not running · linked ${day(environment.linkedAt)}`,
  };
}

function EnvironmentRow({
  environment,
  now,
  onRemove,
}: {
  environment: Environment;
  now: number;
  onRemove: (() => void) | undefined;
}) {
  const { status, meta } = describe(environment, now);
  const content = (
    <>
      <span className="grid size-9 flex-none place-items-center rounded-tile bg-fill-regular text-fg-muted">
        <LaptopIcon size={18} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-2">
          <span className="truncate text-body-lg font-semibold text-fg">{environment.name}</span>
          <span
            aria-hidden="true"
            className={cn(
              "size-1.75 flex-none rounded-capsule",
              environment.online ? "bg-status-done" : "border border-status-idle",
            )}
          />
          <span className="text-label text-fg-subtle">{status}</span>
        </span>
        <span className="text-label text-fg-subtle">{meta}</span>
      </span>
    </>
  );
  const row = "flex items-center gap-3.5 px-4 py-3.5";
  return (
    <li aria-label={environment.name} className="not-first:border-t not-first:border-line-hair">
      {environment.online ? (
        <Link
          to="/computers/$environmentId"
          params={{ environmentId: environment.id }}
          className={cn(row, "text-fg! no-underline hover:bg-fill-hover")}
        >
          <span className="flex min-w-0 flex-1 items-center gap-3.5">{content}</span>
          <span className="flex-none text-right text-label text-fg-muted">Open →</span>
        </Link>
      ) : (
        <div className={row}>
          {/* Offline content fades; Remove stays at full strength (decision 0103). */}
          <span className="flex min-w-0 flex-1 items-center gap-3.5 opacity-60">{content}</span>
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
        </div>
      )}
    </li>
  );
}

function EnvironmentList({ service }: { service: URL }) {
  const desktopHost = useDesktopHost();
  const environments = useSuspenseQuery(accountEnvironmentsQuery(service, desktopHost));
  const { quota, environments: list } = environments.data;
  const refresh = useRefreshAccountEnvironments(service.origin);
  const removal = useComputerRemoval(async ({ id, generation }) => {
    try {
      return await removeAccountEnvironment(service, id, generation, desktopHost);
    } catch (error) {
      // An ended session leaves the page through the session query; the dialog just closes.
      if (error instanceof AccountSessionExpired) return "signed_out";
      throw error;
    }
  }, refresh);
  return (
    <>
      <p className={cn("m-0 text-body-sm text-fg-muted", desktopHost && "-mt-3")}>
        {list.length} / {quota} computers · phones and browsers don't use up a slot
      </p>
      {list.length >= quota && (
        <Alert className="text-status-attention">
          <AlertDescription>
            Computer limit reached ({list.length} / {quota}). Running sigo computer link
            --device-code on a new computer will not link it.
          </AlertDescription>
        </Alert>
      )}
      {list.length === 0 ? (
        <section
          aria-label="Computers"
          className="ring-hairline rounded-card bg-surface-card px-4 py-8 text-center text-fg-muted shadow-rest ring-line-hair"
        >
          No computers linked to this account yet.
        </section>
      ) : (
        <ul
          aria-label="Computers"
          className="ring-hairline m-0 flex list-none flex-col overflow-hidden rounded-card bg-surface-card p-0 shadow-rest ring-line-hair"
        >
          {list.map((environment) => {
            const computer = removableComputer(environment);
            return (
              <EnvironmentRow
                key={environment.id}
                environment={environment}
                now={environments.dataUpdatedAt}
                onRemove={computer && (() => removal.start(computer))}
              />
            );
          })}
        </ul>
      )}
      <RemoveComputerDialog removal={removal} />
    </>
  );
}

/** Place of the Inbox on the first-use page; the list itself comes with SIGO-1281. */
function HomeInbox() {
  const waiting = useAccountWorkspaceInbox(true).items.length;
  return (
    <section aria-labelledby="home-inbox" data-slot="home-inbox" className="flex flex-col gap-1.5">
      <h2 id="home-inbox" className="m-0 text-title font-semibold text-fg">
        Inbox
      </h2>
      <p className="m-0 text-body text-fg-muted">
        {waiting === 0
          ? "Nothing needs you right now."
          : `${waiting} ${waiting === 1 ? "item needs" : "items need"} you. Open the Inbox in the sidebar.`}
      </p>
    </section>
  );
}

export function MyComputersPage({ service, name }: { service: URL; name: string }) {
  const desktopHost = useDesktopHost();
  const environments = useSuspenseQuery({
    ...accountEnvironmentsQuery(service, desktopHost),
    refetchOnMount: "always",
  });
  return (
    <div
      className={cn(
        "bg-surface-ground font-sans text-body text-fg antialiased",
        desktopHost ? "min-h-dvh" : "min-h-full",
      )}
    >
      <main data-layout="environments" className="flex flex-col gap-6">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex min-w-65 flex-1 flex-col gap-1.5">
            <h1 className="m-0 text-headline font-semibold text-fg">My computers</h1>
            <p className="m-0 text-body text-fg-muted">
              Connected through the Relay.
              {!desktopHost && " Open one to watch its terminals."}
            </p>
          </div>
          {desktopHost && <ExplainerEntry />}
        </div>
        {!desktopHost && <HomeInbox />}
        <EnvironmentList service={service} />
        <p className="m-0 text-body-sm text-fg-subtle">
          Install Sigo on a computer and sign in as {name}; it will appear here automatically. On
          servers without a GUI, run{" "}
          <code className="font-mono text-fg-muted">sigo computer link --device-code</code>.
        </p>
        <DeleteAccountSection
          service={service}
          name={name}
          environments={environments.data.environments.length}
        />
      </main>
    </div>
  );
}
