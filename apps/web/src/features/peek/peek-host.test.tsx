import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { expect, test } from "vitest";

import { PeekHost } from "./peek-host.tsx";
import { PeekProvider, usePeek } from "./peek-slot.tsx";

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
    <PeekProvider>
      <Page />
    </PeekProvider>,
  );
  const pane = screen.getByRole("button", { name: "Pane" });
  fireEvent.click(pane);
  expect(await screen.findByRole("dialog")).toBeVisible();
  expect(pane.closest("[inert]")).not.toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Other tab" }));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(pane.closest("[inert]")).toBeNull();
});
