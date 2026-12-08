import { expect } from "@playwright/test";

import { layoutRpc } from "./core-fixture.ts";

export async function seedTerminalSplit(
  socket: string,
  right: string,
  bottom: string,
  { writerSpace = false } = {},
) {
  const leaf = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
  expect(
    (
      await layoutRpc(socket, "doc.set", {
        version: 0,
        value: {
          spaces: [
            {
              id: "space",
              name: "探针",
              folder: "",
              tabs: [
                {
                  id: "tab",
                  name: "探针",
                  root: {
                    id: "columns",
                    type: "column",
                    children: [
                      {
                        id: "rows",
                        type: "row",
                        children: [leaf("sample", "t7"), leaf("right", right)],
                      },
                      leaf("bottom", bottom),
                    ],
                  },
                },
              ],
            },
            ...(writerSpace
              ? [
                  {
                    id: "writer",
                    name: "Writer",
                    folder: "",
                    tabs: [{ id: "writer", name: "Writer", root: leaf("writer", "t7") }],
                  },
                ]
              : []),
          ],
        },
      })
    ).result,
  ).toEqual({ version: 1 });
}
