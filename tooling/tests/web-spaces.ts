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

export async function writeSpaces(socket: string, spaces: readonly ReturnType<typeof space>[]) {
  const { version } = (await layoutRpc(socket, "doc.get")).result as { version: number };
  await layoutRpc(socket, "doc.set", { version, value: { spaces } });
}

/** The Spaces with their tabs, as the core has them. */
export async function storedSpaces(socket: string) {
  const { value } = (await layoutRpc(socket, "doc.get")).result as {
    value: { spaces: { id: string; tabs: { id: string; name?: string | null }[] }[] } | null;
  };
  return value?.spaces ?? [];
}
