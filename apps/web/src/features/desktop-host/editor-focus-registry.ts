import type { Editor } from "@tiptap/core";

export interface TiptapFocusChain {
  focus(position?: undefined, options?: { readonly scrollIntoView?: boolean }): TiptapFocusChain;
  setTextSelection(range: { readonly from: number; readonly to: number }): TiptapFocusChain;
  run(): boolean;
}

/** Structural TipTap editor contract used for focus capture/restore (real `Editor` satisfies it). */
export interface TiptapFocusEditor {
  readonly isDestroyed: boolean;
  readonly isFocused: boolean;
  readonly view: { readonly dom: unknown };
  readonly state: {
    readonly selection: { readonly from: number; readonly to: number };
    readonly doc: { readonly content: { readonly size: number } };
  };
  chain(): TiptapFocusChain;
}

/**
 * Per-editor selection and scroll snapshot captured across WebView first-responder handoffs
 * (`SIGO-1191`). TipTap/ProseMirror owns its selection in editor state, so restoring only the DOM
 * Range is not enough when the editor was focused through a native Scratch overlay.
 */
export interface EditorFocusSnapshot {
  readonly from: number;
  readonly to: number;
  readonly scrollTop: number;
  readonly scrollLeft: number;
}

export interface EditorFocusParticipant {
  readonly key: string;
  readonly getElement: () => HTMLElement | null;
  readonly isFocused: () => boolean;
  readonly capture: () => EditorFocusSnapshot | null;
  readonly restore: (snapshot: EditorFocusSnapshot) => boolean;
}

export interface CapturedEditorFocus {
  readonly key: string;
  readonly snapshot: EditorFocusSnapshot;
}

const participants = new Map<string, Set<EditorFocusParticipant>>();

/** Registers one mounted editor participant for page focus capture/restore. */
export function registerEditorFocusParticipant(participant: EditorFocusParticipant): () => void {
  const existing = participants.get(participant.key);
  const group = existing ?? new Set<EditorFocusParticipant>();
  group.add(participant);
  participants.set(participant.key, group);
  return () => {
    const current = participants.get(participant.key);
    if (!current) return;
    current.delete(participant);
    if (current.size === 0) participants.delete(participant.key);
  };
}

function allParticipants(): EditorFocusParticipant[] {
  const list: EditorFocusParticipant[] = [];
  for (const group of participants.values()) {
    for (const participant of group) list.push(participant);
  }
  return list;
}

function selectionAnchorInside(element: HTMLElement): boolean {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return false;
  const anchor = selection.getRangeAt(0).startContainer;
  return element.contains(anchor);
}

/**
 * Captures the focused editor participant inside `tabElement`. Falls back to a participant that
 * owns the current DOM selection when the active element is already body after a native focus
 * handoff.
 */
export function captureActiveEditorInTab(tabElement: HTMLElement): CapturedEditorFocus | undefined {
  const inTab = allParticipants().filter((participant) => {
    const element = participant.getElement();
    return Boolean(element && tabElement.contains(element));
  });
  const focusedCandidate = inTab.find((participant) => participant.isFocused());
  const selectionCandidate =
    focusedCandidate ??
    inTab.find((participant) => {
      const element = participant.getElement();
      return Boolean(element && selectionAnchorInside(element));
    });
  if (!selectionCandidate) return undefined;
  const snapshot = selectionCandidate.capture();
  if (!snapshot) return undefined;
  return { key: selectionCandidate.key, snapshot };
}

/** Restores one editor participant by key when it is still mounted in `container`. */
export function restoreCapturedEditor(
  captured: CapturedEditorFocus,
  container?: HTMLElement,
): boolean {
  const group = participants.get(captured.key);
  if (!group) return false;
  for (const participant of group) {
    const element = participant.getElement();
    if (!element || !element.isConnected) continue;
    if (container && !container.contains(element)) continue;
    if (participant.restore(captured.snapshot)) return true;
  }
  return false;
}

function isScrollableElement(node: HTMLElement): boolean {
  if (node.matches('article, .thin-scroll, [data-slot="document-editor-content"]')) return true;
  const style = window.getComputedStyle(node);
  return (
    style.overflowY === "auto" ||
    style.overflowY === "scroll" ||
    style.overflowX === "auto" ||
    style.overflowX === "scroll"
  );
}

function findScrollContainer(element: HTMLElement | null): HTMLElement | null {
  let node: HTMLElement | null = element;
  while (node && node !== document.body) {
    if (isScrollableElement(node)) return node;
    node = node.parentElement;
  }
  return null;
}

function clampSelection(
  editor: TiptapFocusEditor,
  from: number,
  to: number,
): { from: number; to: number } {
  const size = editor.state.doc.content.size;
  const clampedFrom = Math.max(0, Math.min(from, size));
  const clampedTo = Math.max(clampedFrom, Math.min(to, size));
  return { from: clampedFrom, to: clampedTo };
}

/**
 * Creates a focus-restore participant for a TipTap editor. Captures the ProseMirror selection
 * (`from`/`to`) plus its scroll container; restore focuses without scroll-jump and reapplies both.
 */
export function createTiptapEditorFocusParticipant(
  key: string,
  editor: TiptapFocusEditor | Editor,
): EditorFocusParticipant {
  const getElement = () => {
    if (editor.isDestroyed) return null;
    return editor.view.dom instanceof HTMLElement ? editor.view.dom : null;
  };
  const getScroll = () => findScrollContainer(getElement());
  return {
    key,
    getElement,
    isFocused: () => {
      const element = getElement();
      if (!element) return false;
      return (
        editor.isFocused ||
        element.contains(document.activeElement) ||
        selectionAnchorInside(element)
      );
    },
    capture: () => {
      const element = getElement();
      if (!element) return null;
      const scroll = getScroll();
      const selection = editor.state.selection;
      return {
        from: selection.from,
        to: selection.to,
        scrollTop: scroll?.scrollTop ?? 0,
        scrollLeft: scroll?.scrollLeft ?? 0,
      };
    },
    restore: (snapshot) => {
      const element = getElement();
      if (!element || !element.isConnected) return false;
      const selection = clampSelection(editor, snapshot.from, snapshot.to);
      try {
        editor
          .chain()
          .focus(undefined, { scrollIntoView: false })
          .setTextSelection(selection)
          .run();
      } catch {
        return false;
      }
      const scroll = getScroll();
      if (scroll) {
        scroll.scrollTop = snapshot.scrollTop;
        scroll.scrollLeft = snapshot.scrollLeft;
      }
      return true;
    },
  };
}
