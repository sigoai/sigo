import { resolveTaskByIdentifier } from "@sigo/tasks/client";
import { parseTaskIdentifier } from "@sigo/tasks/contract";
import { resolveProjectByWorkspaceKey } from "@sigo/workspaces/client";
import { workspaceKeySchema, type WorkspaceBrowserResource } from "@sigo/workspaces/contract";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { createAccountTokenProvider } from "../account/account-credential.ts";
import { useDesktopHost } from "../desktop-host/use-desktop-host.ts";
import type { DesktopWorkbench } from "../desktop/desktop-workbench.ts";
import { projectLink, taskLink } from "./workspaces-links.ts";

/** Resolve stale Workspace ID + linked Task/Project references to their canonical routes. */
export function useWorkspacesForeignLinks({
  requested,
  resource,
  isForeignLink,
  service,
  bridge,
}: {
  readonly requested: string;
  readonly resource: WorkspaceBrowserResource | undefined;
  readonly isForeignLink: boolean;
  readonly service: URL | undefined;
  readonly bridge: DesktopWorkbench | undefined;
}) {
  const navigate = useNavigate();
  const desktopHost = useDesktopHost();
  const [foreignProjectCheckedKey, setForeignProjectCheckedKey] = useState<string | null>(null);
  const [foreignProjectErrorKey, setForeignProjectErrorKey] = useState<string | null>(null);
  const [foreignProjectRetry, setForeignProjectRetry] = useState(0);
  const [foreignTaskCheckedKey, setForeignTaskCheckedKey] = useState<string | null>(null);

  const foreignTaskKey =
    isForeignLink && resource?.kind === "task" && parseTaskIdentifier(resource.id) !== null
      ? `${requested}\n${resource.id}`
      : null;

  useEffect(() => {
    if (!foreignTaskKey || !resource || resource.kind !== "task" || !service) return;
    let cancelled = false;
    const targetIdentifier = resource.id;

    void resolveTaskByIdentifier({
      serviceOrigin: service.origin,
      getToken: createAccountTokenProvider(service, bridge, desktopHost),
      identifier: targetIdentifier,
      workspaceId: requested,
    })
      .then((resolved) => {
        if (cancelled) return;
        if (resolved) {
          void navigate({
            ...taskLink(resolved.workspaceId, resolved.identifier),
            replace: true,
          });
          return;
        }
        setForeignTaskCheckedKey(foreignTaskKey);
      })
      .catch(() => {
        if (!cancelled) setForeignTaskCheckedKey(foreignTaskKey);
      });

    return () => {
      cancelled = true;
    };
  }, [bridge, desktopHost, foreignTaskKey, navigate, requested, resource, service]);

  const foreignProjectReference =
    isForeignLink &&
    resource?.kind === "project" &&
    workspaceKeySchema.safeParse(requested.toUpperCase()).success
      ? resource.id
      : undefined;
  const foreignProjectKey = foreignProjectReference
    ? `${requested}\n${foreignProjectReference}`
    : null;
  useEffect(() => {
    if (!foreignProjectKey || !foreignProjectReference || !service) return;
    const controller = new AbortController();
    void resolveProjectByWorkspaceKey({
      serviceOrigin: service.origin,
      getToken: createAccountTokenProvider(service, bridge, desktopHost),
      workspaceKey: requested,
      reference: foreignProjectReference,
      signal: controller.signal,
    })
      .then((resolved) => {
        if (controller.signal.aborted) return;
        if (resolved) {
          void navigate({
            ...projectLink(resolved.workspaceId, resolved.reference),
            replace: true,
          });
        } else {
          setForeignProjectCheckedKey(foreignProjectKey);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setForeignProjectErrorKey(foreignProjectKey);
      });
    return () => controller.abort();
  }, [
    bridge,
    desktopHost,
    foreignProjectKey,
    foreignProjectReference,
    foreignProjectRetry,
    navigate,
    requested,
    service,
  ]);

  return {
    foreignTaskKey,
    foreignProjectKey,
    foreignProjectReference,
    foreignTaskCheckedKey,
    foreignProjectCheckedKey,
    foreignProjectErrorKey,
    retryForeignProject: () => {
      setForeignProjectErrorKey(null);
      setForeignProjectRetry((attempt) => attempt + 1);
    },
  };
}
