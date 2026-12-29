import { COLLAB_BLOCK_ID_ATTRIBUTE } from "@sigo/collab/schema";
import type { Editor } from "@tiptap/core";
import { GripVertical, MessageSquare, Plus } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type RefObject } from "react";

import { cn } from "../../ui/index.ts";
import {
  canTurnBlockInto,
  deleteTopLevelBlock,
  duplicateTopLevelBlock,
  getBlockTurnIntoId,
  insertParagraphAfterBlock,
  moveTopLevelBlock,
  resolveTopLevelBlock,
  turnTopLevelBlockInto,
  type DocumentTurnIntoBlockId,
} from "./document-block-actions.ts";
import { DocumentBlockMenu } from "./document-block-menu.tsx";

// Left-gutter block controls (`+` insert below & draggable six-dot grip + block menu; SIGO-796, Decision 0077).

export interface DocumentBlockHandleProps {
  readonly editor: Editor | null;
  readonly containerRef: RefObject<HTMLDivElement | null>;
  readonly readOnly: boolean;
  readonly onComment?: ((from: number, to: number) => void) | undefined;
}

interface HoveredBlockState {
  readonly index: number;
  readonly pos: number;
  readonly blockId: string | null;
  readonly top: number;
}

interface MeasuredTopLevelBlock {
  readonly index: number;
  readonly pos: number;
  readonly blockId: string | null;
  readonly top: number;
  readonly bottom: number;
  readonly handleTop: number;
}

interface ActiveBlockDrag {
  readonly fromIndex: number;
  readonly blockId: string | null;
  targetIndex: number;
}

interface DropIndicatorState {
  readonly targetIndex: number;
  readonly top: number;
}

function measureTopLevelBlocks(
  editor: Editor,
  containerEl: HTMLDivElement,
): MeasuredTopLevelBlock[] {
  if (editor.isDestroyed) return [];
  const containerRect = containerEl.getBoundingClientRect();
  const blocks: MeasuredTopLevelBlock[] = [];
  editor.state.doc.forEach((node, offset, index) => {
    const dom = editor.view.nodeDOM(offset);
    if (!(dom instanceof HTMLElement)) return;
    const rect = dom.getBoundingClientRect();
    const rawPaddingTop = window.getComputedStyle(dom).paddingTop;
    const paddingTop = Number.parseFloat(rawPaddingTop);
    const visualTop = rect.top + (Number.isFinite(paddingTop) ? paddingTop : 0);
    const rawId = node.attrs[COLLAB_BLOCK_ID_ATTRIBUTE];
    blocks.push({
      index,
      pos: offset,
      blockId: typeof rawId === "string" && rawId.trim().length > 0 ? rawId : null,
      top: rect.top,
      bottom: rect.bottom,
      handleTop: Math.max(0, Math.round(visualTop - containerRect.top + 2)),
    });
  });
  return blocks;
}

function findBlockAtClientY(
  blocks: readonly MeasuredTopLevelBlock[],
  clientY: number,
): MeasuredTopLevelBlock | null {
  if (blocks.length === 0) return null;
  for (const block of blocks) {
    if (clientY >= block.top && clientY <= block.bottom) return block;
  }
  // Pick the nearest block when hovering in the small vertical gap between blocks.
  let nearest = blocks[0] ?? null;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const block of blocks) {
    const distance =
      clientY < block.top
        ? block.top - clientY
        : clientY > block.bottom
          ? clientY - block.bottom
          : 0;
    if (distance < bestDistance) {
      bestDistance = distance;
      nearest = block;
    }
  }
  return bestDistance <= 20 ? nearest : null;
}

function computeDropSlot(
  blocks: readonly MeasuredTopLevelBlock[],
  containerRectTop: number,
  clientY: number,
): DropIndicatorState | null {
  if (blocks.length === 0) return null;
  for (const block of blocks) {
    const midpoint = (block.top + block.bottom) / 2;
    if (clientY < midpoint) {
      return {
        targetIndex: block.index,
        top: Math.max(0, Math.round(block.top - containerRectTop - 2)),
      };
    }
  }
  const last = blocks[blocks.length - 1];
  if (!last) return null;
  return {
    targetIndex: blocks.length,
    top: Math.max(0, Math.round(last.bottom - containerRectTop + 2)),
  };
}

export function DocumentBlockHandle({
  editor,
  containerRef,
  readOnly,
  onComment,
}: DocumentBlockHandleProps) {
  const [hovered, setHovered] = useState<HoveredBlockState | null>(null);
  const [menuAnchor, setMenuAnchor] = useState<{ readonly x: number; readonly y: number } | null>(
    null,
  );
  const [dropIndicator, setDropIndicator] = useState<DropIndicatorState | null>(null);

  const menuOpenRef = useRef(false);
  const dragRef = useRef<ActiveBlockDrag | null>(null);
  const draggedSincePointerDownRef = useRef(false);

  useEffect(() => {
    menuOpenRef.current = menuAnchor !== null;
  }, [menuAnchor]);

  const disabled = readOnly && !onComment;
  // Track hovered top-level block and capture-phase block drag-and-drop inside the body container.
  useEffect(() => {
    const containerEl = containerRef.current;
    if (disabled || !editor || editor.isDestroyed || !containerEl) {
      setHovered(null);
      setMenuAnchor(null);
      setDropIndicator(null);
      dragRef.current = null;
      return;
    }

    const handleMouseMove = (event: MouseEvent) => {
      if (menuOpenRef.current || dragRef.current) return;
      const blocks = measureTopLevelBlocks(editor, containerEl);
      const matched = findBlockAtClientY(blocks, event.clientY);
      if (!matched) return;
      setHovered((prev) =>
        prev &&
        prev.index === matched.index &&
        prev.pos === matched.pos &&
        prev.blockId === matched.blockId &&
        prev.top === matched.handleTop
          ? prev
          : {
              index: matched.index,
              pos: matched.pos,
              blockId: matched.blockId,
              top: matched.handleTop,
            },
      );
    };

    const handleMouseLeave = () => {
      if (menuOpenRef.current || dragRef.current) return;
      setHovered(null);
    };

    const handleDragOverCapture = (event: DragEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "move";
      const blocks = measureTopLevelBlocks(editor, containerEl);
      const slot = computeDropSlot(blocks, containerEl.getBoundingClientRect().top, event.clientY);
      if (!slot) return;
      drag.targetIndex = slot.targetIndex;
      setDropIndicator(slot);
    };

    const handleDropCapture = (event: DragEvent) => {
      const drag = dragRef.current;
      if (!drag) return;
      event.preventDefault();
      event.stopPropagation();
      const blocks = measureTopLevelBlocks(editor, containerEl);
      const slot =
        event.clientY > 0
          ? computeDropSlot(blocks, containerEl.getBoundingClientRect().top, event.clientY)
          : null;
      const targetIndex = slot ? slot.targetIndex : drag.targetIndex;
      dragRef.current = null;
      setDropIndicator(null);
      moveTopLevelBlock(editor, drag.fromIndex, targetIndex);
    };

    const handleDragEndWindow = () => {
      dragRef.current = null;
      setDropIndicator(null);
    };

    containerEl.addEventListener("mousemove", handleMouseMove);
    containerEl.addEventListener("mouseleave", handleMouseLeave);
    containerEl.addEventListener("dragover", handleDragOverCapture, true);
    containerEl.addEventListener("drop", handleDropCapture, true);
    window.addEventListener("dragend", handleDragEndWindow);

    return () => {
      containerEl.removeEventListener("mousemove", handleMouseMove);
      containerEl.removeEventListener("mouseleave", handleMouseLeave);
      containerEl.removeEventListener("dragover", handleDragOverCapture, true);
      containerEl.removeEventListener("drop", handleDropCapture, true);
      window.removeEventListener("dragend", handleDragEndWindow);
    };
  }, [containerRef, editor, disabled]);

  if (disabled || !editor || editor.isDestroyed) return null;

  const activeBlock = hovered
    ? resolveTopLevelBlock(editor.state.doc, {
        blockId: hovered.blockId,
        pos: hovered.pos,
        index: hovered.index,
      })
    : null;
  const menuOpen = menuAnchor !== null && activeBlock !== null;

  const handleStyle = hovered
    ? ({ "--doc-handle-y": String(hovered.top) } as CSSProperties)
    : undefined;
  const comment =
    activeBlock && onComment
      ? () => onComment(activeBlock.pos, activeBlock.pos + activeBlock.node.nodeSize)
      : undefined;
  if (readOnly)
    return hovered && comment ? (
      <button
        type="button"
        onClick={comment}
        aria-label="Comment on block"
        className="sigo-doc-block-handle absolute left-3 z-10 cursor-pointer rounded-inner bg-transparent p-1 text-fg-muted hover:bg-fill-hover"
        style={handleStyle}
      >
        <MessageSquare aria-hidden className="size-3.5" />
      </button>
    ) : null;
  const dropStyle = dropIndicator
    ? ({ "--doc-drop-y": String(dropIndicator.top) } as CSSProperties)
    : undefined;

  return (
    <>
      {hovered && activeBlock && (
        <div
          data-slot="document-block-handle"
          data-block-index={String(activeBlock.index)}
          data-block-id={activeBlock.blockId ?? undefined}
          style={handleStyle}
          className="sigo-doc-block-handle absolute left-0 z-10 flex w-10.5 items-center justify-end gap-0.5 pr-1 text-fg-subtle select-none"
        >
          <button
            type="button"
            data-slot="document-block-add"
            aria-label="Add block below"
            title="Add block below"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              setMenuAnchor(null);
              insertParagraphAfterBlock(editor, {
                blockId: activeBlock.blockId,
                pos: activeBlock.pos,
                index: activeBlock.index,
              });
            }}
            className="grid h-5.5 w-5 cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <Plus aria-hidden="true" className="size-3.5" strokeWidth={1.6} />
          </button>

          <button
            type="button"
            draggable={true}
            data-slot="document-block-drag-handle"
            aria-label="Drag to reorder or click for block menu"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            title="Drag to move, click for menu"
            onDragStart={(event) => {
              draggedSincePointerDownRef.current = true;
              setMenuAnchor(null);
              dragRef.current = {
                fromIndex: activeBlock.index,
                blockId: activeBlock.blockId,
                targetIndex: activeBlock.index,
              };
              event.dataTransfer.effectAllowed = "move";
              event.dataTransfer.setData(
                "application/x-sigo-block",
                activeBlock.blockId ?? String(activeBlock.index),
              );
            }}
            onDragEnd={() => {
              dragRef.current = null;
              setDropIndicator(null);
            }}
            onPointerDown={() => {
              draggedSincePointerDownRef.current = false;
            }}
            onClick={(event) => {
              if (draggedSincePointerDownRef.current) {
                draggedSincePointerDownRef.current = false;
                return;
              }
              event.stopPropagation();
              if (menuOpen) {
                setMenuAnchor(null);
                return;
              }
              const rect = event.currentTarget.getBoundingClientRect();
              setMenuAnchor({ x: rect.left, y: rect.bottom + 4 });
            }}
            className={cn(
              "grid h-5.5 w-4.5 cursor-grab place-items-center rounded-inner border-0 p-0 text-fg-subtle outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus active:cursor-grabbing",
              menuOpen ? "bg-fill-hover text-fg" : "bg-transparent",
            )}
          >
            <GripVertical aria-hidden="true" className="size-3.5" strokeWidth={1.7} />
          </button>
        </div>
      )}

      {dropIndicator && (
        <div
          aria-hidden="true"
          data-slot="document-block-drop-indicator"
          data-target-index={String(dropIndicator.targetIndex)}
          style={dropStyle}
          className="sigo-doc-block-drop-line pointer-events-none absolute right-0 left-11 z-20 h-0.5 rounded-capsule bg-accent"
        />
      )}

      <DocumentBlockMenu
        open={menuOpen}
        anchor={menuAnchor}
        canTurnInto={activeBlock ? canTurnBlockInto(activeBlock.node) : false}
        activeTurnIntoId={activeBlock ? getBlockTurnIntoId(activeBlock.node) : null}
        onTurnInto={(targetId: DocumentTurnIntoBlockId) => {
          if (!activeBlock) return;
          turnTopLevelBlockInto(
            editor,
            { blockId: activeBlock.blockId, pos: activeBlock.pos, index: activeBlock.index },
            targetId,
          );
        }}
        onComment={comment}
        onDuplicate={() => {
          if (!activeBlock) return;
          duplicateTopLevelBlock(editor, {
            blockId: activeBlock.blockId,
            pos: activeBlock.pos,
            index: activeBlock.index,
          });
        }}
        onDelete={() => {
          if (!activeBlock) return;
          deleteTopLevelBlock(editor, {
            blockId: activeBlock.blockId,
            pos: activeBlock.pos,
            index: activeBlock.index,
          });
        }}
        onClose={() => setMenuAnchor(null)}
      />
    </>
  );
}
