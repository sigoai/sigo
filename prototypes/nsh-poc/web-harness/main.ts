// PROTOTYPE (SIGO-1041): a Web surface page with the real Sigo document TipTap schema
// (@sigo/collab/schema) plus undo/redo, reporting key handling to the native shell.
import { Editor } from "@tiptap/core";
import { UndoRedo } from "@tiptap/extensions";
import { createCollabExtensions } from "@sigo/collab/schema";

declare global {
  interface Window {
    nsh?: { postMessage(data: string): void };
    sigoProbe: () => string;
    sigoEditor: Editor;
  }
}

const t0 = performance.now();
const post = (kind: string, data: Record<string, unknown> = {}) => {
  const msg = JSON.stringify({ kind, t: performance.now(), ...data });
  window.nsh?.postMessage(msg);
  console.log(msg);
};

const editor = new Editor({
  element: document.getElementById("editor")!,
  extensions: [...createCollabExtensions(), UndoRedo],
  content: "<p>Hello from the Sigo Web surface.</p>",
  autofocus: "end",
});
window.sigoEditor = editor;

// Capture-phase observer: records every modified key the page receives and whether the editor
// handled it (defaultPrevented after ProseMirror's handlers run in bubble phase).
window.addEventListener(
  "keydown",
  (e) => {
    if (!(e.metaKey || e.ctrlKey)) return;
    const before = editor.getHTML();
    setTimeout(() => {
      post("key", {
        key: e.key, code: e.code, meta: e.metaKey, ctrl: e.ctrlKey, shift: e.shiftKey,
        prevented: e.defaultPrevented, changed: editor.getHTML() !== before,
        bold: editor.isActive("bold"), italic: editor.isActive("italic"),
      });
    }, 0);
  },
  true,
);

// Shared sign-in: the native shell posts the session token; the page never signs in itself.
window.addEventListener("message", async (e) => {
  let msg: { kind?: string; token?: string };
  try { msg = JSON.parse(String(e.data)); } catch { return; }
  if (msg.kind !== "session" || !msg.token) return;
  const authed = await fetch("/api/whoami", { headers: { Authorization: `Bearer ${msg.token}` } });
  const anon = await fetch("/api/whoami");
  post("session", { authed: authed.status, anon: anon.status, body: await authed.text() });
});

window.sigoProbe = () =>
  JSON.stringify({
    html: editor.getHTML(),
    from: editor.state.selection.from,
    to: editor.state.selection.to,
    focused: editor.isFocused,
    scrollY: window.scrollY,
  });

post("ready", { bootMs: performance.now() - t0, navStart: performance.timeOrigin });
