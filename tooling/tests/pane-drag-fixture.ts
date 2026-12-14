// Pane drag helpers: layout document reads, DOM remount marks, and mount counts.
import type { Page } from "@playwright/test";

import {
  versionedLayoutSchema,
  type LayoutNode,
  type VersionedLayout,
} from "../../contexts/layout/src/contract.ts";
import { layoutRpc } from "./core-fixture.ts";
import { localMounts } from "./local-environment.ts";

export function singleChildGroups(node: LayoutNode): string[] {
  if (node.type !== "row" && node.type !== "column") return [];
  const children = node.children ?? [];
  return [...(children.length < 2 ? [node.id] : []), ...children.flatMap(singleChildGroups)];
}

export async function readDocument(socketPath: string): Promise<VersionedLayout> {
  return versionedLayoutSchema.parse((await layoutRpc(socketPath, "doc.get")).result);
}

/** Tag current pane leaf and terminal input elements so any DOM remount is detected. */
export async function markPanes(page: Page, ids: readonly string[]) {
  await page.evaluate((paneIds) => {
    for (const id of paneIds) {
      const pane = document.querySelector(`[data-layout-pane="${CSS.escape(id)}"]`);
      if (!pane) throw new Error(`Missing pane ${id}`);
      Reflect.set(pane, "sigoDragMark", id);
      const input = pane.querySelector('textarea[aria-label="Terminal input"]');
      if (input) Reflect.set(input, "sigoDragMark", id);
    }
  }, ids);
}

export async function checkMarked(page: Page, ids: readonly string[]) {
  return page.evaluate(
    (paneIds) =>
      paneIds.map((id) => {
        const pane = document.querySelector(`[data-layout-pane="${CSS.escape(id)}"]`);
        const input = pane?.querySelector('textarea[aria-label="Terminal input"]');
        return (
          Reflect.get(pane ?? {}, "sigoDragMark") === id &&
          Reflect.get(input ?? {}, "sigoDragMark") === id
        );
      }),
    ids,
  );
}

export async function mountCount(page: Page, address: string) {
  return (await localMounts(page)).filter((mount) => mount.address === address).length;
}
