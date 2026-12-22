import { describe, expect, test } from "vitest";

import {
  captureActiveEditorInTab,
  createTiptapEditorFocusParticipant,
  registerEditorFocusParticipant,
  restoreCapturedEditor,
  type TiptapFocusEditor,
} from "./editor-focus-registry.ts";

function mountEditorScroll() {
  const article = document.createElement("article");
  article.style.overflowY = "auto";
  const dom = document.createElement("div");
  dom.setAttribute("contenteditable", "true");
  dom.tabIndex = 0;
  article.appendChild(dom);
  const tab = document.createElement("div");
  tab.appendChild(article);
  document.body.appendChild(tab);
  return { tab, article, dom };
}

function fakeTiptapEditor(
  dom: HTMLElement,
  onSelection: (selection: { from: number; to: number }) => void,
): TiptapFocusEditor {
  let selection = { from: 1, to: 1 };
  return {
    isDestroyed: false,
    get isFocused() {
      return document.activeElement === dom;
    },
    view: { dom },
    state: {
      get selection() {
        return selection;
      },
      doc: { content: { size: 20 } },
    },
    chain() {
      let next = selection;
      const chain = {
        focus(_position?: undefined, _options?: { readonly scrollIntoView?: boolean }) {
          dom.focus({ preventScroll: true });
          return chain;
        },
        setTextSelection(range: { readonly from: number; readonly to: number }) {
          next = { from: range.from, to: range.to };
          return chain;
        },
        run() {
          selection = next;
          onSelection(selection);
          return true;
        },
      };
      return chain;
    },
  };
}

describe("editor focus registry", () => {
  test("captures ProseMirror selection and scroll, then restores them for the mounted editor", () => {
    const { tab, article, dom } = mountEditorScroll();
    Object.defineProperty(article, "scrollTop", { value: 220, writable: true });
    let restoredSelection: { from: number; to: number } | undefined;
    const editor = fakeTiptapEditor(dom, (selection) => {
      restoredSelection = selection;
    });
    const unregister = registerEditorFocusParticipant(
      createTiptapEditorFocusParticipant("workspace:doc:body", editor),
    );
    dom.focus({ preventScroll: true });

    const captured = captureActiveEditorInTab(tab);
    expect(captured).toEqual({
      key: "workspace:doc:body",
      snapshot: { from: 1, to: 1, scrollTop: 220, scrollLeft: 0 },
    });

    article.scrollTop = 0;
    dom.blur();
    expect(captured && restoreCapturedEditor(captured, tab)).toBe(true);
    expect(document.activeElement).toBe(dom);
    expect(article.scrollTop).toBe(220);
    expect(restoredSelection).toBeDefined();
    unregister();
    tab.remove();
  });

  test("flags failure when the originating editor is no longer mounted in the active tab", () => {
    const { tab, dom } = mountEditorScroll();
    const editor = fakeTiptapEditor(dom, () => undefined);
    const unregister = registerEditorFocusParticipant(
      createTiptapEditorFocusParticipant("workspace:doc:body", editor),
    );
    dom.focus({ preventScroll: true });
    const captured = captureActiveEditorInTab(tab);
    expect(captured).toBeDefined();
    const otherTab = document.createElement("div");
    document.body.appendChild(otherTab);
    expect(captured && restoreCapturedEditor(captured, otherTab)).toBe(false);
    unregister();
    tab.remove();
    otherTab.remove();
  });
});
