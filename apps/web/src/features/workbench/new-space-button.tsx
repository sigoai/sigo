import type { VersionedLayout } from "@sigo/layout/contract";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { Button, toast } from "../../ui/index.ts";
import { EmptyPage } from "../../ui/patterns/empty-page.tsx";
import { computerLink } from "../environment/computer-links.ts";
import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import type { TabPlace } from "./core-layout.ts";
import { layoutFailure } from "./layout-failure.ts";
import { useCoreLayout } from "./use-core-layout.ts";

/** Opens a Space with a terminal in the home folder. */
export function useNewSpace(client: EnvironmentClient, coreId: string, watched: VersionedLayout) {
  const { environmentId } = client.target;
  const navigate = useNavigate();
  const { layout } = useCoreLayout(client, coreId, watched);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<TabPlace>();
  const published = watched.value?.spaces.some(({ id }) => id === created?.spaceId) ?? false;
  useEffect(() => {
    // The page of a Space that the computer did not publish yet would call it closed.
    if (!created || !published) return;
    const { spaceId, tabId } = created;
    void navigate(
      computerLink(environmentId, { core: coreId, space: spaceId, layoutTab: tabId }),
    ).then(() => {
      setCreated(undefined);
      setCreating(false);
    });
  }, [created, published, environmentId, coreId, navigate]);
  function create() {
    if (!layout || creating) return;
    setCreating(true);
    layout.createTab("shell").then(setCreated, (error: unknown) => {
      setCreating(false);
      toast.error(layoutFailure(error));
    });
  }
  return { create, creating, ready: Boolean(layout) };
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
  const { create, creating, ready } = useNewSpace(client, coreId, watched);
  const button = (
    <Button type="button" size="small" loading={creating} disabled={!ready} onClick={create}>
      New Space
    </Button>
  );
  if (!empty) return <div className="ms-auto flex min-w-0 items-center gap-2">{button}</div>;
  return (
    <EmptyPage
      art="mark"
      title="Put your agents to work"
      detail="A Space is a folder where they keep working after you close Sigo."
      className="ring-hairline m-2 rounded-card bg-surface-pane pb-18 ring-line"
    >
      {button}
    </EmptyPage>
  );
}
