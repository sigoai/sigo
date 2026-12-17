import {
  findFilePane,
  layoutIds,
  layoutVersionSchema,
  versionedLayoutSchema,
  type LayoutSnapshot,
  type LayoutEdit,
  type VersionedLayout,
} from "../contract.ts";
import { applyIntent, findPane } from "./intent-application.ts";

// Read and write the shared layout document owned by core: verify the caller's version, apply the
// intent, and report the settled snapshot or a conflict.

const DOCUMENT = "herdr-app";

export interface CoreDocuments {
  read(name: string): Promise<unknown>;
  write(
    name: string,
    version: number,
    value: LayoutSnapshot,
  ): Promise<{ kind: "result"; value: unknown } | { kind: "conflict" }>;
}

export type EditResult =
  | { kind: "conflict"; snapshot: VersionedLayout }
  | {
      kind: "settled";
      snapshot: VersionedLayout;
      obsolete: boolean;
      createdTabId?: string;
      createdPaneId?: string;
      focusedPaneId?: string;
    };

export async function readLayout(documents: CoreDocuments): Promise<VersionedLayout> {
  return versionedLayoutSchema.parse(await documents.read(DOCUMENT));
}

export async function editLayout(
  documents: CoreDocuments,
  { version, intent }: LayoutEdit,
): Promise<EditResult> {
  const snapshot = await readLayout(documents);
  if (snapshot.version !== version) return { kind: "conflict", snapshot };

  if (intent.kind === "create-terminal")
    throw new TypeError("create-terminal goes through createTerminal.");
  const currentDoc = snapshot.value ?? { spaces: [] };
  if (intent.kind === "open-file-pane") {
    const space = currentDoc.spaces.find(({ id }) => id === intent.spaceId);
    const tab = space?.tabs.find(({ id }) => id === intent.tabId);
    if (!tab) return { kind: "settled", snapshot, obsolete: true };
    const existing = findFilePane(tab.root, intent.path);
    if (existing) {
      return { kind: "settled", snapshot, obsolete: false, focusedPaneId: existing.id };
    }
    const { paneId } = layoutIds(intent);
    if (findPane(tab.root, ({ id }) => id === paneId)) {
      return { kind: "settled", snapshot, obsolete: false, createdPaneId: paneId };
    }
  }
  if (intent.kind === "restore-closed")
    throw new Error("The Host daemon applies restore-closed; it has to ask core what is live.");
  const value = applyIntent(currentDoc, intent);
  if (!value || value === snapshot.value) return { kind: "settled", snapshot, obsolete: !value };
  const result = await documents.write(DOCUMENT, version, value);
  if (result.kind === "conflict")
    return { kind: "conflict", snapshot: await readLayout(documents) };
  return {
    kind: "settled",
    snapshot: { ...layoutVersionSchema.parse(result.value), value },
    obsolete: false,
    ...(intent.kind === "open-file-pane" && { createdPaneId: layoutIds(intent).paneId }),
  };
}

export { DOCUMENT };
