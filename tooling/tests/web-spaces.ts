import { layoutRpc } from "./core-fixture.ts";

// Layouts for the specs of the Web workbench, written to the core as another client would.

const terminalTab = (id: string, address: string, name?: string) => ({
  id,
  ...(name && { name }),
  root: { id: `${id}-pane`, type: "block", content: { terminal: address } },
});

/** A Space with a tab for each terminal. A single tab is named `Shell`; more are named by their program. */
export const space = (id: string, ...addresses: string[]) => ({
  id,
  name: id,
  tabs: addresses.map((address, index) =>
    addresses.length === 1
      ? terminalTab(`${id}-tab`, address, "Shell")
      : terminalTab(`${id}-tab-${index}`, address),
  ),
});

/** A Space with one tab whose terminals are side by side. */
export const splitSpace = (id: string, ...addresses: string[]) => ({
  id,
  name: id,
  tabs: [
    {
      id: `${id}-tab`,
      name: "Split",
      root: {
        id: `${id}-row`,
        type: "row",
        children: addresses.map((address, index) => ({
          id: `${id}-pane-${index}`,
          type: "block",
          content: { terminal: address },
        })),
      },
    },
  ],
});

interface WrittenSpace {
  id: string;
  name: string;
  folder?: string;
  tabs: StoredTab[];
}

export async function writeSpaces(socket: string, spaces: readonly WrittenSpace[]) {
  const { version } = (await layoutRpc(socket, "doc.get")).result as { version: number };
  await layoutRpc(socket, "doc.set", { version, value: { spaces } });
}

export interface StoredNode {
  id: string;
  type: string;
  title?: string;
  content?: { terminal?: string };
  size?: { weight?: number };
  children?: StoredNode[];
}
interface StoredTab {
  id: string;
  name?: string | null;
  root: StoredNode;
}

/** The Spaces with their tabs, as the core has them. */
export async function storedSpaces(socket: string) {
  const { value } = (await layoutRpc(socket, "doc.get")).result as {
    value: { spaces: { id: string; tabs: StoredTab[] }[] } | null;
  };
  return value?.spaces ?? [];
}
