// Hardened `@tiptap/extension-unique-id` extension for stable per-block `blockId` in collaborative editors (ADR-0069).
import {
  combineTransactionSteps,
  findChildren,
  findChildrenInRange,
  getChangedRanges,
  type AnyExtension,
} from "@tiptap/core";
import { UniqueID } from "@tiptap/extension-unique-id";
import { Fragment, Slice, type Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";

import {
  COLLAB_BLOCK_ID_ATTRIBUTE,
  COLLAB_BLOCK_NODE_TYPES,
  createCollabBlockId,
  isValidBlockId,
  nextUniqueBlockId,
} from "./block-ids.ts";

interface ProviderWithEvents {
  on?: (event: string, listener: () => void) => void;
  off?: (event: string, listener: () => void) => void;
}

interface MinimalParentElement {
  contains(target: unknown): boolean;
}

interface MinimalWindow {
  addEventListener(type: string, listener: (event: { target?: unknown }) => void): void;
  removeEventListener(type: string, listener: (event: { target?: unknown }) => void): void;
}

function readGlobalWindow(): MinimalWindow | undefined {
  const candidate: unknown = Reflect.get(globalThis, "window");
  if (
    candidate &&
    typeof candidate === "object" &&
    "addEventListener" in candidate &&
    "removeEventListener" in candidate &&
    typeof candidate.addEventListener === "function" &&
    typeof candidate.removeEventListener === "function"
  ) {
    return candidate as MinimalWindow;
  }
  return undefined;
}

function findCollabProvider(extensions: readonly AnyExtension[]): ProviderWithEvents | undefined {
  for (const ext of extensions) {
    if (ext.name !== "collaboration" && ext.name !== "collaborationCaret") continue;
    const opts = ext.options as { provider?: ProviderWithEvents } | undefined;
    if (opts?.provider && typeof opts.provider === "object") {
      return opts.provider;
    }
  }
  return undefined;
}

function assignAllMissingOrDuplicateIds(
  state: EditorState,
  types: readonly string[],
  attributeName: string,
  generate: (ctx: { node: ProseMirrorNode; pos: number }) => string,
): Transaction | null {
  const { tr, doc } = state;
  const allNodes = findChildren(doc, (node) => types.includes(node.type.name));
  const usedIds = new Set<string>();
  for (const { node, pos } of allNodes) {
    const currentId = node.attrs[attributeName];
    if (isValidBlockId(currentId) && !usedIds.has(currentId)) {
      usedIds.add(currentId);
      continue;
    }
    const nextId = nextUniqueBlockId(usedIds, () => generate({ node, pos }));
    tr.setNodeMarkup(pos, undefined, { ...node.attrs, [attributeName]: nextId });
  }
  if (!tr.steps.length) return null;
  tr.setMeta("__uniqueIDTransaction", true);
  tr.setMeta("addToHistory", false);
  return tr;
}

function stripBlockIdsFromFragment(
  fragment: Fragment,
  types: readonly string[],
  attributeName: string,
): Fragment {
  const list: ProseMirrorNode[] = [];
  fragment.forEach((node) => {
    if (node.isText) {
      list.push(node);
      return;
    }
    const children = stripBlockIdsFromFragment(node.content, types, attributeName);
    if (!types.includes(node.type.name)) {
      list.push(node.copy(children));
      return;
    }
    list.push(node.type.create({ ...node.attrs, [attributeName]: null }, children, node.marks));
  });
  return Fragment.from(list);
}

const CollabUniqueID = UniqueID.extend({
  onCreate() {
    if (!this.options.updateDocument) return;
    const extensions = this.editor.extensionManager.extensions;
    const collaboration = extensions.find((ext) => ext.name === "collaboration");
    const provider = findCollabProvider(extensions);
    const types = [...COLLAB_BLOCK_NODE_TYPES];
    const { attributeName, generateID } = this.options;

    const createIds = () => {
      if (this.editor.isDestroyed || !this.editor.isEditable) return;
      const tr = assignAllMissingOrDuplicateIds(this.editor.state, types, attributeName, (ctx) =>
        String(generateID(ctx)),
      );
      if (tr) {
        this.editor.view.dispatch(tr);
      }
      if (provider && typeof provider.off === "function") {
        provider.off("synced", createIds);
      }
    };

    if (collaboration) {
      if (provider && typeof provider.on === "function" && typeof provider.off === "function") {
        provider.on("synced", createIds);
        this.storage.cleanupSyncedListener = () => provider.off?.("synced", createIds);
      }
      return;
    }

    createIds();
  },

  addProseMirrorPlugins() {
    if (!this.options.updateDocument) return [];
    const extensionStorage = this.storage as { needsInitialIdGeneration?: boolean };
    const extensions = this.editor.extensionManager.extensions;
    const collaboration = extensions.find((ext) => ext.name === "collaboration");
    const provider = findCollabProvider(extensions);
    const hasEventProvider =
      provider !== undefined &&
      typeof provider.on === "function" &&
      typeof provider.off === "function";
    if (collaboration && !hasEventProvider) {
      extensionStorage.needsInitialIdGeneration = true;
    }

    let dragSourceElement: unknown = null;
    let transformPasted = false;
    const types = [...COLLAB_BLOCK_NODE_TYPES];
    const { attributeName, generateID, filterTransaction } = this.options;

    return [
      new Plugin({
        key: new PluginKey("uniqueID"),
        appendTransaction: (transactions, oldState, newState) => {
          if (!this.editor.isEditable) return;

          if (transactions.some((tr) => Boolean(tr.getMeta("y-sync$")))) {
            if (extensionStorage.needsInitialIdGeneration) {
              // Giving the editor's empty placeholder an ID publishes it as a local
              // edit before the first Yjs body arrives.
              const placeholder = newState.doc.type.createAndFill();
              if (placeholder && newState.doc.eq(placeholder)) return;
              extensionStorage.needsInitialIdGeneration = false;
              const initTr = assignAllMissingOrDuplicateIds(newState, types, attributeName, (ctx) =>
                String(generateID(ctx)),
              );
              if (initTr) {
                initTr.setStoredMarks(newState.tr.storedMarks);
                return initTr;
              }
            }
            return;
          }

          const hasDocChanges =
            transactions.some((tr) => tr.docChanged) && !oldState.doc.eq(newState.doc);
          const filteredOut =
            filterTransaction !== null && transactions.some((tr) => !filterTransaction(tr));
          if (!hasDocChanges || filteredOut) return;

          const transform = combineTransactionSteps(oldState.doc, [...transactions]);
          const { mapping } = transform;
          const allBlocks = findChildren(newState.doc, (node) => types.includes(node.type.name));

          // Detect splitting at offset 0 of a non-empty block (creating an empty block before it):
          // the newly created leading empty block receives a fresh ID while the original text keeps its ID.
          const oldNonEmptyIds = new Set<string>();
          for (const { node } of findChildren(oldState.doc, (n) => types.includes(n.type.name))) {
            const oldId = node.attrs[attributeName];
            if (isValidBlockId(oldId) && node.content.size > 0) {
              oldNonEmptyIds.add(oldId);
            }
          }
          const forceFreshAtPos = new Set<number>();
          for (const { newRange } of getChangedRanges(transform)) {
            const changedBlocks = findChildrenInRange(newState.doc, newRange, (node) =>
              types.includes(node.type.name),
            );
            for (let i = 0; i < changedBlocks.length - 1; i += 1) {
              const current = changedBlocks[i];
              const next = changedBlocks[i + 1];
              if (!current || !next) continue;
              const curId = current.node.attrs[attributeName];
              if (
                !current.node.isLeaf &&
                current.node.content.size === 0 &&
                current.node.type === next.node.type &&
                isValidBlockId(curId) &&
                next.node.attrs[attributeName] === curId &&
                oldNonEmptyIds.has(curId)
              ) {
                forceFreshAtPos.add(current.pos);
              }
            }
          }

          // Reserve existing owners first so duplicating/pasting a block before an existing block
          // never steals the existing block's stable ID.
          const reservedPosById = new Map<string, number>();
          for (const { node, pos } of allBlocks) {
            if (forceFreshAtPos.has(pos)) continue;
            const id = node.attrs[attributeName];
            if (!isValidBlockId(id) || reservedPosById.has(id)) continue;
            const mapped = mapping.invert().mapResult(pos);
            if (!mapped.deleted) {
              const oldNode = oldState.doc.nodeAt(mapped.pos);
              if (oldNode && oldNode.attrs[attributeName] === id) {
                reservedPosById.set(id, pos);
              }
            }
          }

          const usedIds = new Set<string>(reservedPosById.keys());
          const { tr } = newState;

          for (const { node, pos } of allBlocks) {
            const id = node.attrs[attributeName];
            const mustRegenerate =
              forceFreshAtPos.has(pos) ||
              !isValidBlockId(id) ||
              (reservedPosById.has(id) ? reservedPosById.get(id) !== pos : usedIds.has(id));
            if (!mustRegenerate && isValidBlockId(id)) {
              usedIds.add(id);
              continue;
            }
            const nextId = nextUniqueBlockId(usedIds, () => String(generateID({ node, pos })));
            tr.setNodeMarkup(pos, undefined, { ...node.attrs, [attributeName]: nextId });
          }

          if (!tr.steps.length) return;
          tr.setStoredMarks(newState.tr.storedMarks);
          tr.setMeta("__uniqueIDTransaction", true);
          return tr;
        },

        view(view) {
          const win = readGlobalWindow();
          if (!win) {
            return {};
          }
          const handleDragstart = (event: { target?: unknown }) => {
            const parent = (view.dom as { parentElement?: MinimalParentElement | null })
              .parentElement;
            dragSourceElement =
              parent && event.target !== undefined && parent.contains(event.target) ? parent : null;
          };
          win.addEventListener("dragstart", handleDragstart);
          return {
            destroy() {
              win.removeEventListener("dragstart", handleDragstart);
            },
          };
        },

        props: {
          handleDOMEvents: {
            drop: (view, event) => {
              const dragging = (view as unknown as { dragging?: { move?: boolean } | null })
                .dragging;
              const effect = event.dataTransfer?.effectAllowed;
              const isInternalMove =
                Boolean(dragging?.move) &&
                !event.altKey &&
                !event.ctrlKey &&
                event.dataTransfer?.dropEffect !== "copy" &&
                effect !== "copy";
              if (isInternalMove) {
                dragSourceElement = null;
                transformPasted = false;
                return false;
              }
              if (
                dragSourceElement !== view.dom.parentElement ||
                effect === "copyMove" ||
                effect === "copy"
              ) {
                dragSourceElement = null;
                transformPasted = true;
              }
              return false;
            },
            paste: () => {
              // A cut can reclaim its ID. appendTransaction protects surviving owners.
              transformPasted = false;
              return false;
            },
          },
          transformPasted: (slice) => {
            if (!transformPasted) return slice;
            transformPasted = false;
            return new Slice(
              stripBlockIdsFromFragment(slice.content, types, attributeName),
              slice.openStart,
              slice.openEnd,
            );
          },
        },
      }),
    ];
  },
});

/** Creates the configured `@tiptap/extension-unique-id` extension for the shared collaboration schema. */
export function createCollabUniqueIdExtension(): AnyExtension {
  return CollabUniqueID.configure({
    attributeName: COLLAB_BLOCK_ID_ATTRIBUTE,
    types: [...COLLAB_BLOCK_NODE_TYPES],
    generateID: createCollabBlockId,
  });
}
