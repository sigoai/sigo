// Tiptap collaboration extensions and caret rendering for a live collab session.
import type { AnyExtension } from "@tiptap/core";
import { Collaboration } from "@tiptap/extension-collaboration";
import {
  CollaborationCaret,
  type CollaborationCaretOptions,
} from "@tiptap/extension-collaboration-caret";
import type { DecorationAttrs, EditorView } from "@tiptap/pm/view";
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import type * as Y from "yjs";

import type { CollabPersistencePort } from "./client-persistence.ts";
import { getDefaultCollabPersistence, hasLocalCollabDocument } from "./client-persistence.ts";
import type { CollabAwarenessUser, CollabDocumentSession } from "./client-support.ts";
import { COLLAB_XML_FRAGMENT_NAME, markdownToYjsState } from "./schema.ts";

const LOCAL_ORIGIN = "sigo-collab-local";

export interface CollabBindingExtensionsOptions {
  readonly session: CollabDocumentSession;
  readonly field?: string | undefined;
  readonly useSharedUndoManager?: boolean | undefined;
  readonly user?: CollabAwarenessUser | undefined;
  readonly renderCaret?: CollaborationCaretOptions["render"] | undefined;
  readonly renderSelection?: ((user: Record<string, unknown>) => DecorationAttrs) | undefined;
}

interface MinimalDomElement {
  className: string;
  textContent: string | null;
  readonly style: { setProperty(name: string, value: string): void };
  setAttribute(name: string, value: string): void;
  appendChild(child: MinimalDomElement): void;
}

interface MinimalDomDocument {
  createElement(tag: string): MinimalDomElement;
}

const DEFAULT_CARET_COLOR = "var(--line-presence-1)";
const SAFE_HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const SAFE_TOKEN_COLOR_RE =
  /^var\(--(?:accent|line-presence-[1-4]|label-(?:gray|red|orange|yellow|green|teal|blue|violet))\)$/;

/**
 * Strictly validates an untrusted remote awareness color before placing it into CSS properties or inline style strings.
 * Permits only safe `#rgb`/`#rrggbb` hex values and known design-token variables (`var(--label-*)`, `var(--accent)`),
 * failing closed to `var(--label-violet)` on any other input.
 */
export function sanitizeCollabCaretColor(raw: unknown): string {
  if (typeof raw !== "string") return DEFAULT_CARET_COLOR;
  const trimmed = raw.trim();
  if (SAFE_HEX_COLOR_RE.test(trimmed) || SAFE_TOKEN_COLOR_RE.test(trimmed)) {
    return trimmed;
  }
  return DEFAULT_CARET_COLOR;
}

function defaultRenderCaret(
  user: Record<string, unknown>,
): ReturnType<CollaborationCaretOptions["render"]> {
  const doc = Reflect.get(globalThis, "document") as MinimalDomDocument;
  const name = typeof user["name"] === "string" ? user["name"].trim() : "";
  const color = sanitizeCollabCaretColor(user["color"]);

  const cursor = doc.createElement("span");
  cursor.className = "sigo-collab-caret";
  cursor.style.setProperty("--collab-caret-color", color);
  if (name.length > 0) {
    cursor.setAttribute("role", "img");
    cursor.setAttribute("aria-label", `${name} is editing here`);
    const label = doc.createElement("span");
    label.className = "sigo-collab-caret-label";
    label.setAttribute("aria-hidden", "true");
    label.textContent = name;
    cursor.appendChild(label);
  }
  return cursor as unknown as ReturnType<CollaborationCaretOptions["render"]>;
}

function defaultRenderSelection(user: Record<string, unknown>): DecorationAttrs {
  const color = sanitizeCollabCaretColor(user["color"]);
  return {
    nodeName: "span",
    class: "sigo-collab-selection",
    style: `--collab-caret-color: ${color}`,
  };
}

// When two editors (`title` + `default`) share one session-owned `Y.UndoManager`, individual editor
// views must never call `undoManager.destroy()` on unmount (e.g., React StrictMode double-mount),
// which would drop `undoManager` from `trackedOrigins` and break Redo.
const SharedUndoCollaboration = Collaboration.extend({
  addProseMirrorPlugins() {
    const plugins = this.parent?.() ?? [];
    const sharedUndoManager = (
      this.options as { yUndoOptions?: { undoManager?: Y.UndoManager } } | undefined
    )?.yUndoOptions?.undoManager;
    if (!sharedUndoManager) return plugins;

    for (const plugin of plugins) {
      if (plugin.spec.key !== yUndoPluginKey) continue;
      plugin.spec.view = (view: EditorView) => {
        // Ensure self-origin tracking stays active so Undo always pushes onto Redo.
        sharedUndoManager.trackedOrigins.add(sharedUndoManager);
        const onStackItemAdded = ({
          stackItem,
        }: {
          stackItem: { meta: Map<unknown, unknown> };
        }) => {
          const syncState = ySyncPluginKey.getState(view.state) as
            | { binding?: { beforeTransactionSelection?: unknown } }
            | undefined;
          const undoState = yUndoPluginKey.getState(view.state) as
            | { prevSel?: unknown }
            | undefined;
          const binding = syncState?.binding;
          if (!binding) return;
          const selection =
            sharedUndoManager.undoing || sharedUndoManager.redoing
              ? binding.beforeTransactionSelection
              : undoState?.prevSel;
          stackItem.meta.set(binding, selection);
        };
        sharedUndoManager.on("stack-item-added", onStackItemAdded);
        return {
          destroy: () => {
            sharedUndoManager.off("stack-item-added", onStackItemAdded);
          },
        };
      };
    }
    return plugins;
  },
});

/**
 * Builds the Tiptap `Collaboration` + `CollaborationCaret` extensions bound to a live
 * `CollabDocumentSession` while keeping all Yjs / `@tiptap/y-tiptap` imports quarantined inside `@sigo/collab`.
 */
export function createCollabBindingExtensions(
  options: CollabBindingExtensionsOptions,
): AnyExtension[] {
  const field = options.field ?? COLLAB_XML_FRAGMENT_NAME;
  const caretUser = options.user
    ? {
        name: options.user.name,
        color: sanitizeCollabCaretColor(options.user.color),
        ...(options.user.accountId !== undefined && { accountId: options.user.accountId }),
      }
    : {};

  const collaborationExt = options.useSharedUndoManager ? SharedUndoCollaboration : Collaboration;

  return [
    collaborationExt.configure({
      document: options.session.document,
      field,
      yUndoOptions: {
        trackedOrigins: [ySyncPluginKey, LOCAL_ORIGIN, null],
        ...(options.useSharedUndoManager && { undoManager: options.session.undoManager }),
      },
    }),
    CollaborationCaret.configure({
      provider: options.session.caretProvider,
      user: caretUser,
      render: options.renderCaret ?? defaultRenderCaret,
      selectionRender: options.renderSelection ?? defaultRenderSelection,
    }),
  ];
}

/**
 * Creates a client-owned Yjs document from markdown and persists it into IndexedDB for a newly
 * created Task (online or offline, ADR-0060). Never used to overwrite existing remote rooms.
 */
export async function persistLocalCollabMarkdown(
  workspaceId: string,
  roomId: string,
  markdown: string,
  persistence: CollabPersistencePort = getDefaultCollabPersistence(workspaceId),
): Promise<boolean> {
  if (markdown.trim().length === 0) return false;
  const state = markdownToYjsState(markdown);
  if (persistence.saveIfUnchanged) {
    return persistence.saveIfUnchanged(workspaceId, roomId, null, { state });
  }
  if (await hasLocalCollabDocument(workspaceId, roomId, persistence)) return false;
  await persistence.save(workspaceId, roomId, state);
  return true;
}
