import { expect } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";

/** Place a different real PTY in each Space so an independent probe confirms inputs do not cross. */
export async function writeProbeSpaces(socket: string, ids: string[], addresses: string[]) {
  expect(addresses).toHaveLength(ids.length);
  const spaces = ids.map((id, index) => ({
    id,
    name: id,
    folder: "",
    tabs: [
      {
        id: id + "-tab",
        name: id,
        root: { type: "block", id: id + "-pane", content: { terminal: addresses[index] } },
      },
    ],
  }));
  const { version } = (await layoutRpc(socket, "doc.get")).result;
  expect((await layoutRpc(socket, "doc.set", { version, value: { spaces } })).result).toEqual({
    version: version + 1,
  });
}
