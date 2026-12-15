import { useRefreshAccountEnvironments } from "@sigo/accounts/headless";
import {
  environmentStreamEventSchema,
  type EnvironmentStreamEvent,
} from "@sigo/environment/contract";
import { parseLayoutViews, type LayoutView } from "@sigo/layout/client";
import type { AccountEnvironments } from "@sigo/relay/contract";
import { offlineSnapshotTtl } from "@sigo/state";
import { useQueryClient, useSuspenseQuery } from "@tanstack/react-query";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Alert, AlertDescription, Button, cn } from "../../ui/index.ts";
import { AccountSessionExpired, removeAccountEnvironment } from "../account/account-api.ts";
import { AccountHeader, LaptopIcon } from "../account/account-chrome.tsx";
import { DeleteAccountSection } from "../account/account-deletion.tsx";
import { accountEnvironmentsQuery } from "../account/account-session.ts";
import { environmentClient } from "../environment/environment-api.ts";
import { getEnvironmentProjectionStore } from "../environment/environment-projection.ts";
import { browserRelayAccount } from "../environment/remote-connection.ts";
import { ExplainerEntry } from "../explainers/explainer-entry.tsx";
import {
  canUseWebLease,
  getWebAccessLease,
  webSnapshotAccount,
  type WebAccessLease,
} from "../security/access-scopes.ts";
import { webOfflineSnapshot } from "../security/offline-snapshot.ts";
import { layoutKey, layoutSnapshotTopic } from "../workbench/layout-keys.ts";
import { workbenchLink } from "../workbench/workbench-links.ts";
import { removableComputer, RemoveComputerDialog, useComputerRemoval } from "./remove-computer.tsx";

// "My computers" (route `/`): WebEnvironments design board. The list is prefetched by the route loader,
// falling back to route loading/error states when unavailable; it refreshes every 10 seconds and keeps
// the previous list if a background refresh fails. Online status, latency, and last-seen time come from
// the Relay: Host daemon comes online after connecting to EnvironmentRelay with the environment key, and
// latency is the round-trip time from Host daemon to the Relay. Online computers show "Open ->", which
// issues a Service-signed grant and opens their terminals over E2E encryption. Offline computers offer "Remove" behind a
// confirm dialog (decision 0103).

type Environment = AccountEnvironments["environments"][0];
interface CachedComputer {
  scope: string;
  accountId: string;
  lease: WebAccessLease;
  event: Extract<EnvironmentStreamEvent, { kind: "snapshot" }>;
  savedAt: number;
  layout: { savedAt: number; views: Record<string, LayoutView> } | undefined;
}

function day(date: Date) {
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function offlineFor(since: Date, now: number) {
  const minutes = Math.max(0, Math.floor((now - since.getTime()) / 60_000));
  if (minutes < 60) return minutes < 1 ? "Offline" : `Offline ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Offline ${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `Offline ${days} ${days === 1 ? "day" : "days"}`;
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
  service,
  now,
  onRemove,
}: {
  environment: Environment;
  service: URL;
  now: number;
  onRemove: (() => void) | undefined;
}) {
  const { id, online } = environment;
  const serviceOrigin = service.origin;
  const snapshotScope = JSON.stringify([serviceOrigin, id]);
  const [cached, setCached] = useState<CachedComputer>();
  const queryClient = useQueryClient();
  const router = useRouter();
  const accountId = webSnapshotAccount(serviceOrigin);
  useEffect(() => {
    if (online) return;
    const lease = getWebAccessLease({ origin: serviceOrigin, environmentId: id });
    if (!accountId) return;
    const cache = webOfflineSnapshot(lease, "environment", 512 * 1024);
    const controller = new AbortController();
    void cache?.read().then(async (snapshot) => {
      if (!snapshot || controller.signal.aborted || !canUseWebLease(lease)) return;
      const parsed = environmentStreamEventSchema.safeParse(snapshot.value);
      if (!parsed.success || parsed.data.kind !== "snapshot") return;
      const coreIds = parsed.data.directory.cores.map(({ coreId }) => coreId);
      const [layout] = await Promise.all([
        webOfflineSnapshot(lease, layoutSnapshotTopic(coreIds), 512 * 1024)
          ?.read()
          .then(
            (record) =>
              record && { savedAt: record.savedAt, views: parseLayoutViews(record.value) },
          )
          .catch(() => undefined),
        router
          .preloadRoute({ ...workbenchLink(id), search: { service: serviceOrigin } })
          .catch(() => undefined),
      ]);
      if (!controller.signal.aborted && canUseWebLease(lease))
        setCached({
          scope: snapshotScope,
          accountId,
          lease,
          event: parsed.data,
          savedAt: snapshot.savedAt,
          layout,
        });
    });
    return () => controller.abort();
  }, [accountId, id, online, router, serviceOrigin, snapshotScope]);
  const { status, meta } = describe(environment, now);
  function client() {
    return environmentClient({
      via: "relay",
      service,
      environmentId: id,
      account: browserRelayAccount(service),
    });
  }
  function openCached() {
    if (
      !cached ||
      cached.scope !== snapshotScope ||
      !canUseWebLease(cached.lease) ||
      webSnapshotAccount(serviceOrigin) !== cached.accountId ||
      cached.savedAt + offlineSnapshotTtl <= Date.now()
    )
      return;
    const target = client();
    if (!target.access || !canUseWebLease(target.access)) return;
    getEnvironmentProjectionStore(target).applyOfflineSnapshot(cached.event, cached.savedAt);
    if (!cached.layout || cached.layout.savedAt + offlineSnapshotTtl <= Date.now()) return;
    for (const [coreId, view] of Object.entries(cached.layout.views))
      queryClient.setQueryData<LayoutView>(
        layoutKey(target, coreId),
        (previous) => previous ?? view,
      );
  }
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
          {...workbenchLink(environment.id)}
          onPointerEnter={() => client().prewarm?.("pointer")}
          onFocus={() => client().prewarm?.("focus")}
          className={cn(row, "text-fg no-underline hover:bg-fill-hover")}
        >
          {content}
          <span className="w-22.5 flex-none text-right text-label text-fg-muted">Open →</span>
        </Link>
      ) : (
        <div className={row}>
          {/* Offline content fades; Remove stays at full strength (decision 0103). */}
          <span className="flex min-w-0 flex-1 items-center gap-3.5 opacity-60">{content}</span>
          {cached?.scope === snapshotScope &&
            cached.accountId === accountId &&
            cached.savedAt + offlineSnapshotTtl > now && (
              <Link
                {...workbenchLink(environment.id)}
                onClick={openCached}
                className="flex-none text-label text-fg-muted hover:text-fg hover:underline"
              >
                Open snapshot
              </Link>
            )}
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
  const environments = useSuspenseQuery(accountEnvironmentsQuery(service));
  const { quota, environments: list } = environments.data;
  const refresh = useRefreshAccountEnvironments(service.origin);
  const removal = useComputerRemoval(async ({ id, generation }) => {
    try {
      return await removeAccountEnvironment(service, id, generation);
    } catch (error) {
      // An ended session leaves the page through the session query; the dialog just closes.
      if (error instanceof AccountSessionExpired) return "signed_out";
      throw error;
    }
  }, refresh);
  return (
    <>
      <p className="m-0 -mt-3 text-body-sm text-fg-muted">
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
                service={service}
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

export function MyComputersPage({
  service,
  name,
  image,
}: {
  service: URL;
  name: string;
  image?: string | null | undefined;
}) {
  const environments = useSuspenseQuery({
    ...accountEnvironmentsQuery(service),
    refetchOnMount: "always",
  });
  return (
    <div className="min-h-dvh bg-surface-ground font-sans text-body text-fg antialiased [&>header]:border-b-0">
      <AccountHeader service={service} name={name} image={image} />
      <main data-layout="environments" className="flex flex-col gap-6">
        <div className="flex flex-wrap items-end gap-4">
          <div className="flex min-w-65 flex-1 flex-col gap-1.5">
            <h1 className="m-0 text-headline font-semibold text-fg">My computers</h1>
            <p className="m-0 text-body text-fg-muted">
              Connected through the Relay. Content is end-to-end encrypted; the Relay cannot see
              terminal text.
            </p>
          </div>
          <ExplainerEntry />
        </div>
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
