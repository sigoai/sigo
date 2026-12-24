import { createFilesTreeModel, type FilesChannelClient } from "@sigo/files/client";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test } from "vitest";

import { SpaceFilesContext, type SpaceFiles } from "../files/space-files.ts";
import { PeekHost } from "./peek-host.tsx";
import { PeekProvider, usePeek } from "./peek-slot.tsx";

const tree = createFilesTreeModel();
/** A computer that never answers. */
const client: Partial<FilesChannelClient> = {
  openRootForFile: () => new Promise(() => undefined),
  getState: () => ({ status: "idle", endReason: undefined }),
  subscribe: () => () => undefined,
};
const space: SpaceFiles = {
  files: { client: client as FilesChannelClient, treeOf: () => tree, key: "e" },
  tree,
  environmentId: "e",
  coreId: "c",
  openAsPane: () => undefined,
  insertPath: () => undefined,
};

function Page() {
  const peek = usePeek();
  const [tab, setTab] = useState("one");
  return (
    <>
      <button type="button" onClick={() => setTab("two")}>
        Other tab
      </button>
      <PeekHost place={tab}>
        <button
          type="button"
          onClick={() =>
            peek.open({
              kind: "file",
              reference: { environmentId: "e", coreId: "c", path: "/repo/a.ts" },
            })
          }
        >
          Pane
        </button>
      </PeekHost>
    </>
  );
}

test("the panes take no input under a peek, and another tab closes it", async () => {
  render(
    <QueryClientProvider client={createTestQueryClient()}>
      <PeekProvider>
        <SpaceFilesContext value={space}>
          <Page />
        </SpaceFilesContext>
      </PeekProvider>
    </QueryClientProvider>,
  );
  const pane = screen.getByRole("button", { name: "Pane" });
  fireEvent.click(pane);
  expect(await screen.findByRole("dialog")).toBeVisible();
  expect(pane.closest("[inert]")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Other tab" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(pane.closest("[inert]")).toBeNull();
});
