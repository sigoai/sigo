import type { VersionedLayout } from "@sigo/layout/contract";
import { useNavigate } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";

import { cn, DropdownMenuItem, toast } from "../../../ui/index.ts";
import { computerLink } from "../../environment/computer-links.ts";
import type { EnvironmentClient } from "../../environment/environment-api.ts";
import type { KnownPlaces } from "../../environment/known-places.ts";
import { useAccountInbox } from "../../inbox/account-inbox.ts";
import type { TabPlace } from "../../workbench/core-layout.ts";
import { layoutFailure } from "../../workbench/layout-failure.ts";
import { useNewSpace } from "../../workbench/new-space-button.tsx";
import { useCoreLayout } from "../../workbench/use-core-layout.ts";
import { iconButtonClass } from "./sidebar-row.ts";

export function NewSpaceAction({
  client,
  name,
  coreId,
  layout,
}: {
  client: EnvironmentClient;
  name: string;
  coreId: string;
  layout: VersionedLayout;
}) {
  const { create, creating, ready } = useNewSpace(client, coreId, layout);
  const label = `New Space on ${name}`;
  const disabled = creating || !ready;
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      className={cn(iconButtonClass, "size-6 disabled:cursor-default")}
      disabled={disabled}
      onClick={create}
    >
      <Plus aria-hidden="true" className="size-3.5" />
    </button>
  );
}

/** A menu closes at once. Keep the requested address until the computer publishes its layout. */
export function useSpaceMenu(places: readonly KnownPlaces[], shownId: string | undefined) {
  const { clientFor } = useAccountInbox();
  const navigate = useNavigate();
  const [pending, setPending] = useState<{
    environmentId: string;
    coreId: string;
    created?: TabPlace;
  }>();
  const layout = places.find(({ environmentId }) => environmentId === pending?.environmentId)
    ?.layouts?.[pending?.coreId ?? ""];
  const published = layout?.value?.spaces.some(({ id }) => id === pending?.created?.spaceId);
  useEffect(() => {
    if (!pending?.created || !published) return;
    const { environmentId, coreId, created } = pending;
    void navigate(
      computerLink(environmentId, {
        core: coreId,
        space: created.spaceId,
        layoutTab: created.tabId,
      }),
    ).then(() => setPending(undefined));
  }, [pending, published, navigate]);

  const place = places.find(({ environmentId }) => environmentId === shownId);
  const core = place?.cores.find(({ machine }) => !machine);
  const watched = core && place?.layouts?.[core.coreId];
  if (!shownId || !core || !watched) {
    return (
      <DropdownMenuItem disabled>
        <Plus aria-hidden="true" />
        New Space (Offline)
      </DropdownMenuItem>
    );
  }
  const { coreId } = core;
  const environmentId = shownId;
  return (
    <SpaceMenuItem
      key={environmentId}
      client={clientFor(environmentId)}
      coreId={coreId}
      watched={watched}
      disabled={Boolean(pending)}
      onCreate={(create) => {
        setPending({ environmentId, coreId });
        create().then(
          (created) => setPending({ environmentId, coreId, created }),
          (error: unknown) => {
            setPending(undefined);
            toast.error(layoutFailure(error));
          },
        );
      }}
    />
  );
}

function SpaceMenuItem({
  client,
  coreId,
  watched,
  disabled,
  onCreate,
}: {
  client: EnvironmentClient;
  coreId: string;
  watched: VersionedLayout;
  disabled: boolean;
  onCreate: (create: () => Promise<TabPlace>) => void;
}) {
  const { layout } = useCoreLayout(client, coreId, watched);
  return (
    <DropdownMenuItem
      disabled={disabled || !layout}
      onSelect={() => {
        if (layout) onCreate(() => layout.createTab("shell"));
      }}
    >
      <Plus aria-hidden="true" />
      New Space
    </DropdownMenuItem>
  );
}
