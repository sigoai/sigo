import type { VersionedLayout } from "@sigo/layout/contract";
import { useState } from "react";

import { Button } from "../../ui/index.ts";
import { useEnvironmentContext } from "../environment/environment-context.ts";
import type { TabPlace } from "./core-layout.ts";
import { layoutFailure } from "./layout-failure.ts";
import { useCoreLayout } from "./use-core-layout.ts";

/** Opens a Space with a terminal in the home folder. The computer page loads it with the workbench. */
export default function NewSpaceButton({
  coreId,
  watched,
  large = false,
  onCreated,
}: {
  coreId: string;
  watched: VersionedLayout;
  /** The one thing to do on a page without a Space. */
  large?: boolean;
  /** The computer can publish the Space later than this. */
  onCreated: (place: TabPlace) => void;
}) {
  const { client } = useEnvironmentContext();
  const { layout } = useCoreLayout(client, coreId, watched);
  const [creating, setCreating] = useState(false);
  const [failure, setFailure] = useState<string>();
  function create() {
    setCreating(true);
    setFailure(undefined);
    layout?.createTab("shell").then(onCreated, (error: unknown) => {
      setCreating(false);
      setFailure(layoutFailure(error));
    });
  }
  return (
    <>
      {failure && (
        <span role="alert" className="min-w-0 truncate text-label text-danger" title={failure}>
          {failure}
        </span>
      )}
      <Button
        type="button"
        {...(large ? { variant: "primary" as const } : { size: "small" as const })}
        loading={creating}
        disabled={!layout}
        onClick={create}
      >
        New Space
      </Button>
    </>
  );
}
