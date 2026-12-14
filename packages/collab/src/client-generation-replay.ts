// Safe 3-way `blockId` + `title` fragment replay when reconnecting after room compaction (`stale_generation`).
import * as Y from "yjs";

import {
  COLLAB_BLOCK_ID_ATTRIBUTE,
  collectYDocBlockIds,
  ensureYDocBlockIds,
  isValidBlockId,
} from "./block-ids.ts";
import {
  extractTopLevelBlocks,
  findAnchorIndexInTarget,
  findBlockIndexById,
  insertClonedElementAt,
  removeElementBlockIds,
  replayTitleFragment,
} from "./client-generation-xml.ts";
import { COLLAB_TITLE_XML_FRAGMENT_NAME } from "./generation-contract.ts";
import { COLLAB_XML_FRAGMENT_NAME } from "./schema.ts";

export interface ReplayGenerationDiffInput {
  readonly baseState: Uint8Array | null;
  readonly localState: Uint8Array;
  readonly targetDoc: Y.Doc;
  readonly field?: string | undefined;
  readonly titleField?: string | undefined;
  readonly origin?: unknown;
}

export interface ReplayGenerationDiffResult {
  readonly applied: boolean;
  readonly modifiedBlocks: number;
  readonly addedBlocks: number;
  readonly deletedBlocks: number;
  readonly conflictBlocks: number;
  readonly titleReplayed: boolean;
}

/**
 * Computes a 3-way diff between `baseState` (`syncedBase`), `localState`, and `targetDoc` (the new
 * room generation) by `blockId` (and optional top-level `title` fragment), and replays ONLY blocks
 * locally added, modified, or deleted onto `targetDoc`. Untouched blocks are never overwritten, and
 * concurrent edits on the same block preserve both contents with unique `blockId`s.
 */
export function replayGenerationDiff(input: ReplayGenerationDiffInput): ReplayGenerationDiffResult {
  const field = input.field ?? COLLAB_XML_FRAGMENT_NAME;
  const titleField = input.titleField ?? COLLAB_TITLE_XML_FRAGMENT_NAME;
  const { targetDoc, origin } = input;

  if (input.localState.byteLength === 0) {
    return {
      applied: false,
      modifiedBlocks: 0,
      addedBlocks: 0,
      deletedBlocks: 0,
      conflictBlocks: 0,
      titleReplayed: false,
    };
  }

  const baseDoc = new Y.Doc({ gc: true });
  const localDoc = new Y.Doc({ gc: true });
  try {
    if (input.baseState && input.baseState.byteLength > 0) {
      Y.applyUpdate(baseDoc, input.baseState);
    }
    Y.applyUpdate(localDoc, input.localState);

    const baseBlocks = extractTopLevelBlocks(baseDoc, field);
    const localBlocks = extractTopLevelBlocks(localDoc, field);
    const targetBlocksInitial = extractTopLevelBlocks(targetDoc, field);

    const baseById = new Map(baseBlocks.map((b) => [b.id, b]));
    const localById = new Map(localBlocks.map((b) => [b.id, b]));
    const targetById = new Map(targetBlocksInitial.map((b) => [b.id, b]));

    let modifiedBlocks = 0;
    let addedBlocks = 0;
    let deletedBlocks = 0;
    let conflictBlocks = 0;

    const usedIds = new Set<string>(collectYDocBlockIds(targetDoc, field));
    const targetFragment = targetDoc.getXmlFragment(field);

    const hasBodyChanges =
      baseBlocks.some((b) => !localById.has(b.id)) ||
      localBlocks.some((b) => {
        const baseBlock = baseById.get(b.id);
        return !baseBlock || baseBlock.contentKey !== b.contentKey;
      });

    if (hasBodyChanges) {
      targetDoc.transact(() => {
        // 1. Apply locally deleted blocks ONLY if untouched on the new generation.
        for (const baseBlock of baseBlocks) {
          if (localById.has(baseBlock.id)) continue;
          const targetBlock = targetById.get(baseBlock.id);
          if (!targetBlock) continue;
          if (targetBlock.contentKey !== baseBlock.contentKey) {
            continue;
          }
          const idx = findBlockIndexById(targetFragment, baseBlock.id);
          if (idx >= 0) {
            targetFragment.delete(idx, 1);
            deletedBlocks += 1;
          }
        }

        // 2. Apply locally modified and locally added blocks in document order so relative
        //    anchor positions of newly inserted blocks stay exact.
        for (let i = 0; i < localBlocks.length; i += 1) {
          const localBlock = localBlocks[i];
          if (!localBlock) continue;
          const baseBlock = baseById.get(localBlock.id);

          if (baseBlock) {
            if (localBlock.contentKey === baseBlock.contentKey) {
              continue;
            }
            const targetBlock = targetById.get(localBlock.id);
            if (targetBlock) {
              if (targetBlock.contentKey === localBlock.contentKey) continue;
              const targetIdx = findBlockIndexById(targetFragment, localBlock.id);
              if (targetIdx < 0) continue;

              if (targetBlock.contentKey === baseBlock.contentKey) {
                removeElementBlockIds(targetBlock.element, usedIds);
                targetFragment.delete(targetIdx, 1);
                insertClonedElementAt(targetFragment, targetIdx, localBlock.element, usedIds, {
                  regenerateAllIds: false,
                  forcedRootBlockId: localBlock.id,
                });
                modifiedBlocks += 1;
              } else {
                // Concurrent edit on the same block: preserve both blocks with unique blockIds.
                insertClonedElementAt(targetFragment, targetIdx + 1, localBlock.element, usedIds, {
                  regenerateAllIds: true,
                });
                conflictBlocks += 1;
              }
            } else {
              // Remote deleted this block while local modified it: preserve local's edit at its anchor.
              const insertIdx = findAnchorIndexInTarget(targetFragment, localBlocks, i);
              const keepId = !usedIds.has(localBlock.id) ? localBlock.id : undefined;
              insertClonedElementAt(targetFragment, insertIdx, localBlock.element, usedIds, {
                regenerateAllIds: keepId === undefined,
                forcedRootBlockId: keepId,
              });
              modifiedBlocks += 1;
            }
            continue;
          }

          // Locally added block (not in syncedBase).
          const existingTarget = targetById.get(localBlock.id);
          if (existingTarget) {
            if (existingTarget.contentKey === localBlock.contentKey) continue;
            const targetIdx = findBlockIndexById(targetFragment, localBlock.id);
            if (targetIdx >= 0) {
              insertClonedElementAt(targetFragment, targetIdx + 1, localBlock.element, usedIds, {
                regenerateAllIds: true,
              });
              conflictBlocks += 1;
            }
            continue;
          }

          const insertIdx = findAnchorIndexInTarget(targetFragment, localBlocks, i);
          const keepId =
            isValidBlockId(localBlock.element.getAttribute(COLLAB_BLOCK_ID_ATTRIBUTE)) &&
            !usedIds.has(localBlock.id)
              ? localBlock.id
              : undefined;
          insertClonedElementAt(targetFragment, insertIdx, localBlock.element, usedIds, {
            regenerateAllIds: keepId === undefined,
            forcedRootBlockId: keepId,
          });
          addedBlocks += 1;
        }
      }, origin);

      if (modifiedBlocks > 0 || addedBlocks > 0 || deletedBlocks > 0 || conflictBlocks > 0) {
        ensureYDocBlockIds(targetDoc, { field, origin });
      }
    }

    const titleReplayed = replayTitleFragment(baseDoc, localDoc, targetDoc, titleField, origin);
    const applied =
      modifiedBlocks > 0 ||
      addedBlocks > 0 ||
      deletedBlocks > 0 ||
      conflictBlocks > 0 ||
      titleReplayed;

    return {
      applied,
      modifiedBlocks,
      addedBlocks,
      deletedBlocks,
      conflictBlocks,
      titleReplayed,
    };
  } finally {
    baseDoc.destroy();
    localDoc.destroy();
  }
}
