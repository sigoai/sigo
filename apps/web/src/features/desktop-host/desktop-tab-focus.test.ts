import {
  decodeWebToNative,
  encodeNativeToWeb,
  type DesktopBridgeTransport,
  type NativeToWebInit,
} from "@sigo/desktop-bridge";
import { describe, expect, test } from "vitest";

import { createDesktopHost } from "./desktop-host.ts";
import { createDesktopTabFocusHandle } from "./desktop-tab-focus.ts";
import {
  registerEditorFocusParticipant,
  type EditorFocusSnapshot,
} from "./editor-focus-registry.ts";

function createHost() {
  const listeners = new Set<(bytes: Uint8Array) => void>();
  const transport: DesktopBridgeTransport = {
    host: "desktop",
    serviceOrigin: "https://api.sigo.test",
    send(bytes) {
      decodeWebToNative(bytes);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const deliver = (message: NativeToWebInit) => {
    const encoded = encodeNativeToWeb(message);
    for (const listener of listeners) listener(encoded);
  };
  const host = createDesktopHost(transport);
  return { host, deliver };
}

function mountTab(route = "/") {
  const tab = document.createElement("div");
  tab.setAttribute("data-slot", "desktop-web-tab");
  tab.setAttribute("data-tab-id", "primary");
  tab.setAttribute("data-route", route);
  tab.setAttribute("data-active", "true");
  const article = document.createElement("article");
  article.style.overflowY = "auto";
  const editor = document.createElement("div");
  editor.setAttribute("contenteditable", "true");
  editor.tabIndex = 0;
  editor.textContent = "Draft body";
  article.appendChild(editor);
  tab.appendChild(article);
  document.body.appendChild(tab);
  return { tab, article, editor };
}

describe("desktop tab focus controller", () => {
  test("captures and restores TipTap selection and scroll for the same page and generation", () => {
    const { host } = createHost();
    const route = host.getTabPool().tabs[0]?.route ?? "/";
    const { tab, article, editor } = mountTab(route);
    Object.defineProperty(article, "scrollTop", { value: 180, writable: true });
    const handle = createDesktopTabFocusHandle(host);
    handle.setTabElement("primary", tab);

    let selection = { from: 3, to: 7 };
    let focused = false;
    const unregister = registerEditorFocusParticipant({
      key: "document:ws-1:d1:body",
      getElement: () => editor,
      isFocused: () => document.activeElement === editor,
      capture: (): EditorFocusSnapshot => ({
        ...selection,
        scrollTop: article.scrollTop,
        scrollLeft: article.scrollLeft,
      }),
      restore: (snapshot) => {
        selection = { from: snapshot.from, to: snapshot.to };
        article.scrollTop = snapshot.scrollTop;
        focused = true;
        editor.focus({ preventScroll: true });
        return true;
      },
    });
    editor.focus({ preventScroll: true });
    handle.captureActiveTab();

    selection = { from: 0, to: 0 };
    article.scrollTop = 0;
    editor.blur();
    expect(
      handle.restoreTabFocus({
        tabId: "primary",
        route,
        restoreCaret: true,
        generation: host.getFocusGeneration(),
      }),
    ).toBe(true);
    expect(selection).toEqual({ from: 3, to: 7 });
    expect(article.scrollTop).toBe(180);
    expect(focused).toBe(true);
    unregister();
    tab.remove();
    host.dispose();
  });

  test("ignores stale generations and restores only the current route", () => {
    const { host, deliver } = createHost();
    const route = host.getTabPool().tabs[0]?.route ?? "/";
    const { tab, editor } = mountTab(route);
    const handle = createDesktopTabFocusHandle(host);
    handle.setTabElement("primary", tab);
    editor.focus({ preventScroll: true });
    const range = document.createRange();
    range.setStart(editor.firstChild ?? editor, 2);
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    handle.captureActiveTab();

    deliver({
      requestId: "",
      payload: { case: "webFocusState", value: { pageFocused: false, generation: 4n } },
    });
    deliver({
      requestId: "",
      payload: { case: "webFocusState", value: { pageFocused: true, generation: 5n } },
    });
    expect(
      handle.restoreTabFocus({
        tabId: "primary",
        route,
        restoreCaret: true,
        generation: 4,
      }),
    ).toBe(false);
    expect(
      handle.restoreTabFocus({
        tabId: "primary",
        route: "/?workspaces=ws-1&document=other",
        restoreCaret: true,
        generation: 5,
      }),
    ).toBe(false);
    tab.remove();
    host.dispose();
  });

  test("blocks keys, paste, and IME input while opening and ignores stale resume", () => {
    const { host, deliver } = createHost();
    const route = host.getTabPool().tabs[0]?.route ?? "/";
    const { tab, editor } = mountTab(route);
    const handle = createDesktopTabFocusHandle(host);
    handle.setTabElement("primary", tab);
    const detach = handle.attach();
    editor.focus({ preventScroll: true });
    expect(document.activeElement).toBe(editor);

    deliver({
      requestId: "",
      payload: { case: "webFocusState", value: { pageFocused: false, generation: 4n } },
    });
    expect(host.isPageFocusSuspended()).toBe(true);
    expect(document.activeElement).not.toBe(editor);
    expect(
      handle.restoreTabFocus({
        tabId: "primary",
        route,
        restoreCaret: true,
        generation: host.getFocusGeneration(),
      }),
    ).toBe(false);

    const reachedEditor: string[] = [];
    for (const type of ["keydown", "beforeinput", "paste", "compositionstart"]) {
      editor.addEventListener(type, () => {
        reachedEditor.push(type);
      });
    }
    const events = [
      new KeyboardEvent("keydown", { key: "a", bubbles: true, cancelable: true }),
      new Event("beforeinput", { bubbles: true, cancelable: true }),
      new Event("paste", { bubbles: true, cancelable: true }),
      new Event("compositionstart", { bubbles: true, cancelable: true }),
    ];
    for (const event of events) {
      editor.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(reachedEditor).toEqual([]);

    // Stale resume events from an older generation neither resume the page nor steal focus.
    deliver({
      requestId: "",
      payload: { case: "webFocusState", value: { pageFocused: true, generation: 3n } },
    });
    expect(host.isPageFocusSuspended()).toBe(true);
    deliver({
      requestId: "",
      payload: {
        case: "focusWebSurface",
        value: { tabId: "primary", restoreCaret: true, generation: 3n, route },
      },
    });
    expect(
      host.restoreTabFocus({ tabId: "primary", route, restoreCaret: true, generation: 3 }),
    ).toBe(false);
    expect(document.activeElement).not.toBe(editor);

    deliver({
      requestId: "",
      payload: { case: "webFocusState", value: { pageFocused: true, generation: 5n } },
    });
    expect(host.isPageFocusSuspended()).toBe(false);
    const resumed = new KeyboardEvent("keydown", { key: "b", bubbles: true, cancelable: true });
    editor.dispatchEvent(resumed);
    expect(resumed.defaultPrevented).toBe(false);
    expect(reachedEditor).toEqual(["keydown"]);

    detach();
    tab.remove();
    host.dispose();
  });
});
