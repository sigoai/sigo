import type { VersionedLayout } from "@sigo/layout/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useState } from "react";

import { Button, toast } from "../../ui/index.ts";
import { EmptyPage } from "../../ui/patterns/empty-page.tsx";
import { computerLink } from "../environment/computer-links.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import type { CreatedTab } from "./core-layout.ts";
import { coreLayoutOf } from "./core-layouts.ts";
import { layoutFailure } from "./layout-failure.ts";
import { engineQuery } from "./use-core-layout.ts";

/** Wait for the published layout, which can skip straight past a Space closed on another device. */
export function usePublishedSpace(
  created: CreatedTab | undefined,
  watched: VersionedLayout | undefined,
  environmentId: string | undefined,
  coreId: string | undefined,
  clear: () => void,
) {
  const navigate = useNavigate();
  const finish = useEffectEvent(clear);
  const version = watched?.version;
  const published = watched?.value?.spaces.some(({ id }) => id === created?.spaceId);
  useEffect(() => {
    if (!created || !environmentId || !coreId || published === undefined || version === undefined)
      return;
    if (version < created.version) return;
    const { spaceId, tabId } = created;
    if (!published) {
      if (version === created.version) return;
      toast.error("The new Space closed before it opened here. Create another Space.");
      finish();
      return;
    }
    finish();
    void navigate(
      computerLink(environmentId, { core: coreId, space: spaceId, layoutTab: tabId }),
    ).catch(() => toast.error("Could not open the new Space. Choose it in the sidebar."));
  }, [created, published, version, environmentId, coreId, navigate]);
}

/** Opens a Space with a terminal in the home folder. */
export function useNewSpace(
  client: EnvironmentClient,
  coreId: string | undefined,
  watched: VersionedLayout | undefined,
) {
  const { environmentId } = client.target;
  const queries = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedTab>();
  usePublishedSpace(created, watched, environmentId, coreId, () => {
    setCreated(undefined);
    setCreating(false);
  });
  function create() {
    if (creating || !coreId || !watched) return;
    setCreating(true);
    // Merely listing computers must not load the terminal engine, even for a missing terminal link.
    void queries
      .ensureQueryData(engineQuery)
      .then((engine) => {
        const layout = coreLayoutOf(client, coreId, engine, watched);
        layout.follow(watched);
        return layout.createTab("shell");
      })
      .then(setCreated, (error: unknown) => {
        setCreating(false);
        toast.error(layoutFailure(error));
      });
  }
  return { create, creating };
}

export default function NewSpaceButton({
  coreId,
  watched,
  empty,
}: {
  coreId: string;
  watched: VersionedLayout;
  empty: boolean;
}) {
  const { client } = useEnvironmentContext();
  const { create, creating } = useNewSpace(client, coreId, watched);
  const button = (
    <Button type="button" size="small" loading={creating} onClick={create}>
      New Space
    </Button>
  );
  if (!empty) return <div className="ms-auto flex min-w-0 items-center gap-2">{button}</div>;
  return (
    <EmptyPage
      art="mark"
      title="Put your agents to work"
      detail="A Space is a folder where they keep working after you close Sigo."
      className="ring-hairline m-(--card-gap) rounded-card bg-surface-pane pb-18 ring-line"
    >
      {button}
    </EmptyPage>
  );
}
