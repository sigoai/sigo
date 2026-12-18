// PROTOTYPE (SIGO-1041): Sigo desktop workbench shell on nsh. Shell UI only (tabs, pane chrome,
// palette, Web surface host); terminal bytes, VT, rendering and input live in Rust (`sigo-native`).
import { gpuView, keymap, mount, nativeComponent, type NativeComponentRef, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { Popover } from "nsh/base";
import { Window } from "nsh/desktop";
import { Sigo, SigoWeb } from "sigo-native";

const PaneGpu = gpuView<{ paneId: string }>("sigo/pane", { props: ["paneId"] });
const PaneInput = nativeComponent<{ paneId: string }>("sigo.input", { props: ["paneId"] });
// Round 2: Sigo-owned CAMetalLayer surface + render thread per pane (default); "gpuview" = round-1 path.
const PaneSurface = nativeComponent<{ paneId: string }>("sigo.pane", { props: ["paneId"] });
const renderPath = Sigo.env("SIGO_POC_RENDER") || "surface";

const paneCount = Number(Sigo.env("SIGO_POC_PANES") || "1");
const webDir = Sigo.env("SIGO_POC_WEB_DIR");
// Round 2 G4 no-loopback candidates: "loopback" (round 1), "file" (<WebView src="file://...">),
// "scheme-html" / "scheme-src" (Rust SigoWeb: nsh WebView + url_scheme("sigo-app")).
const webImpl = Sigo.env("SIGO_POC_WEB_IMPL") || "loopback";
const webUrl = webImpl === "file" ? `file://${webDir}/index.html` : webImpl.startsWith("scheme") ? "" : webDir ? Sigo.serve(webDir) + (Sigo.env("SIGO_POC_WEB_PATH") || "/") : Sigo.env("SIGO_POC_WEB_URL") || "about:blank";
const startTab = Number(Sigo.env("SIGO_POC_TAB") || "0");
const tabs = ["Terminals", "Web"] as const;
const active = signal(startTab);
const palette = signal(false);
// First Web surface opens lazily (SIGO_POC_WEB_LAZY=1) so its open time can be measured from the request.
const webLazy = Sigo.env("SIGO_POC_WEB_LAZY") === "1";
const webMounted = signal(!webLazy || startTab === 1);
let webOpenRequestedAt = webLazy ? 0 : Date.now();
let web: WebViewRef | undefined;
// Round 3 G4: shared sign-in against the real Service (SIGO_POC_G4=1). Native holds the credential
// (Keychain), mints a short-lived Account JWT, and posts it to the page; the page probes Service routes
// with it (statuses and response shapes only), stores it where apps/web keeps its bearer and reloads, and
// finally clears every Web store on the bridge's sign-out. The JWT is never logged.
const g4 = Sigo.env("SIGO_POC_G4") === "1";
const g4Service = Sigo.env("SIGO_POC_SERVICE") || "https://api.sigo.sh";
let g4Ready = 0;
let g4Ws = "";
const g4Script = `if (!window.__g4loaded) { window.__g4loaded = document.readyState === "loading" ? "document-start" : "late"; try { (() => {
  const post = (kind, o) => window.nsh && window.nsh.postMessage(JSON.stringify(Object.assign({ kind }, o || {})));
  const svc = ${JSON.stringify(g4Service)};
  const key = "sigo-account:" + new URL(svc).origin;
  const census = async () => {
    let idb = null; try { idb = (await indexedDB.databases()).length; } catch (e) { idb = "err " + e; }
    let cache = null; try { cache = (await caches.keys()).length; } catch (e) { cache = "n/a"; }
    return { localStorage: localStorage.length, localStorageKeys: Object.keys(localStorage).sort(), sessionStorage: sessionStorage.length, indexedDB: idb, cacheStorage: cache, hasAccountKey: localStorage.getItem(key) !== null };
  };
  const of = window.fetch.bind(window);
  const seen = [];
  window.fetch = async (input, init) => {
    const url = String((input && input.url) || input);
    const r = await of(input, init);
    try { const u = new URL(url, location.href); if (u.origin === new URL(svc).origin) { const hh = (init && init.headers) || (input && input.headers); const auth = !!hh && (typeof hh.get === "function" ? hh.get("authorization") : hh.Authorization || hh.authorization); seen.push((init && init.method ? init.method + " " : "") + (auth ? "[bearer] " : "[no bearer] ") + u.pathname.replace(new RegExp("/[A-Za-z0-9_-]{16,}", "g"), "/:id") + " " + r.status); } } catch {}
    return r;
  };
  window.__g4snap = async () => post("g4-snap", { requests: seen, census: await census(), signInUi: /sign in|continue with/i.test(document.body ? document.body.innerText : ""), title: document.title });
  window.addEventListener("message", async (e) => {
    let m; try { m = JSON.parse(String(e.data)); } catch { return; }
    if (m.kind === "g4-jwt") {
      const h = { Authorization: "Bearer " + m.token };
      const shape = (j) => j === null ? "null" : Array.isArray(j) ? "array[" + j.length + "]" : typeof j === "object" ? Object.keys(j).sort().join("|") : typeof j;
      const probe = async (path, auth) => { try { const r = await of(svc + path, auth ? { headers: h } : {}); let sh = null; try { sh = shape(await r.json()); } catch {} return { path: m.ws ? path.split(m.ws).join(":id") : path, auth: auth ? "jwt" : "none", status: r.status, shape: sh }; } catch (err) { return { path, status: 0, err: String(err) }; } };
      const paths = ["/api/auth/get-session", "/v1/workspaces", "/v1/workspaces/tasks/search?q=task", "/v1/workspaces/documents/search?q=doc", "/v1/workspaces/" + m.ws + "/sync/rpc/__poc_probe", "/v1/cloud/usage"];
      const results = [];
      for (const p of paths) { results.push(await probe(p, true)); results.push(await probe(p, false)); }
      post("g4-probe", { results });
      localStorage.setItem(key, m.token);
      post("g4-stored", {});
      setTimeout(() => location.reload(), 300);
    } else if (m.kind === "g4-signout") {
      localStorage.clear(); sessionStorage.clear();
      try { for (const d of await indexedDB.databases()) if (d.name) indexedDB.deleteDatabase(d.name); } catch {}
      try { for (const k of await caches.keys()) await caches.delete(k); } catch {}
      post("g4-cleared", {});
      setTimeout(() => location.reload(), 500);
    }
  });
  // The shell calls this after every load (window.nsh is not there yet while this script first runs).
  let readied = false;
  window.__g4ready = async () => { if (readied) return; readied = true; post("g4-ready", { census: await census(), injected: window.__g4loaded }); };
})(); } catch (e) { window.__g4loaded = "error " + e; } }`;
const g4OnMessage = (data: string) => {
  if (!g4) return;
  if (data.includes('"kind":"g4-ready"')) {
    g4Ready += 1;
    log(`g4 ready #${g4Ready}`);
    if (g4Ready === 1) {
      const st = Sigo.accountLoad();
      log(`g4 native ${st}`);
      try { g4Ws = JSON.parse(st).firstWorkspaceId || ""; } catch {}
      const token = Sigo.accountJwt();
      web?.postMessage(JSON.stringify({ kind: "g4-jwt", token, ws: g4Ws }));
    } else if (g4Ready === 2) {
      // apps/web booted with the JWT as its bearer: give it time to load, then snapshot what it did.
      setTimeout(() => web?.injectJavaScript("window.__g4snap && window.__g4snap()"), Number(Sigo.env("SIGO_POC_G4_WAIT_MS") || "12000"));
    } else if (g4Ready === 3) {
      log("g4 done");
    }
  } else if (data.includes('"kind":"g4-snap"')) {
    log(`g4 native signout ${Sigo.accountSignOut()}`);
    web?.postMessage(JSON.stringify({ kind: "g4-signout" }));
  }
};
const probe = (why: string) => {
  web?.evaluate("typeof window.sigoProbe === 'function' ? window.sigoProbe() : JSON.stringify({ title: document.title, root: document.getElementById('root')?.childElementCount ?? null, hasFocus: document.hasFocus(), active: document.activeElement?.tagName })", { timeout: 3000 })
    .then((r) => log(`probe ${why} ${String(r.value)}`), (e) => log(`probe ${why} failed ${e?.code ?? e}`));
};
// Round 2 G4: hidden->visible switch timing. The probe (injected before the page's own scripts) runs a rAF
// loop and reports the first frame after a gap (the WebView was hidden), in epoch ms like Date.now() here.
const webProbe = Sigo.env("SIGO_POC_WEB_PROBE") === "1";
const webFocus = Sigo.env("SIGO_POC_WEB_FOCUS") || "native"; // native | ref | none
const probeScript = `(() => {
  let last = 0, armed = false;
  const now = () => performance.timeOrigin + performance.now();
  window.__sigoArm = () => { armed = true; return now(); };
  const tick = () => {
    const t = now();
    if (armed) { armed = false; window.nsh && window.nsh.postMessage(JSON.stringify({ kind: "visible", at: t, gap: t - last, vis: document.visibilityState })); }
    last = t; requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  window.addEventListener("error", (e) => window.nsh && window.nsh.postMessage(JSON.stringify({ kind: "err", msg: String(e.message || ""), src: String((e.target && (e.target.src || e.target.href)) || e.filename || "") })), true);
  window.addEventListener("unhandledrejection", (e) => window.nsh && window.nsh.postMessage(JSON.stringify({ kind: "rejection", msg: String(e.reason) })));
  document.addEventListener("visibilitychange", () => window.nsh && window.nsh.postMessage(JSON.stringify({ kind: "visibility", at: now(), vis: document.visibilityState })));
})();`;
// Web surface host contract candidate: keep the page's DOM selection across hidden -> visible + first
// responder (WebKit puts the caret at the start of a contenteditable when the WKWebView becomes first
// responder again). Saves the last selection while the page has focus, restores it right after focus.
const keepSelectionScript = `(() => {
  let saved = null;
  document.addEventListener("selectionchange", () => {
    if (!document.hasFocus()) return;
    const s = getSelection();
    if (s && s.rangeCount) saved = s.getRangeAt(0).cloneRange();
  });
  window.addEventListener("blur", () => { window.__sigoSaved = saved; });
  window.addEventListener("focus", () => {
    const r = window.__sigoSaved; if (!r) return;
    setTimeout(() => { const s = getSelection(); s.removeAllRanges(); s.addRange(r); }, 0);
  });
})();`;
const webKeepSel = Sigo.env("SIGO_POC_WEB_KEEPSEL") === "1";
let switchAt = 0;
// The focused pane's input ref: leaving the Web tab hands the keyboard focus back to the terminal.
let terminalInput: NativeComponentRef | undefined;
const switchTab = (i: number) => {
  if (i === 1 && !webMounted()) { webOpenRequestedAt = Date.now(); log("web open requested"); webMounted.set(true); }
  if (active() === 1 && i !== 1) probe("leave-web");
  if (i === 1 && active() !== 1) {
    switchAt = Date.now();
    // Arm first, synchronously before the tab becomes visible: the next rAF the page runs is the visible one.
    if (webProbe) web?.injectJavaScript("window.__sigoArm && window.__sigoArm()");
    log(`web switch requested at ${switchAt}`);
  }
  active.set(i);
  if (i === 1 && webFocus === "ref") web?.focus();
  // Native fallback: after nsh has unhidden the tab (next turn), make the WKWebView first responder.
  if (i === 1 && webFocus === "native") setTimeout(() => Sigo.focusWeb(), 16);
  if (i === 0 && webFocus === "native") setTimeout(() => terminalInput?.command("focus", {}), 16);
  if (i === 1) setTimeout(() => probe("enter-web"), 300);
};
const log = (msg: string) => console.log(`[sigo-poc] ${Date.now()} ${msg}`);

function Pane(props: { id: string }) {
  let input!: NativeComponentRef;
  if (props.id === "pane-0") setTimeout(() => { terminalInput = input; input.command("focus", {}); }, 300);
  return (
    <View style={{ flex: 1, margin: 2, borderRadius: 6, overflow: "hidden", backgroundColor: "#1e1e1e" }}>
      <View style={{ height: 22, paddingLeft: 8, justifyContent: "center", backgroundColor: "#2a2a2a" }}>
        <Text style={{ fontSize: 11, color: "#bbbbbb" }}>{props.id}</Text>
      </View>
      {renderPath === "gpuview" ? (
        <PaneGpu paneId={props.id} style={{ flex: 1 }}>
          <PaneInput ref={input} paneId={props.id} style={{ flex: 1 }} />
        </PaneGpu>
      ) : (
        <PaneSurface ref={input} paneId={props.id} style={{ flex: 1 }} />
      )}
    </View>
  );
}

function Grid() {
  const cols = paneCount <= 1 ? 1 : paneCount <= 4 ? 2 : 4;
  const rows = Math.ceil(paneCount / cols);
  const ids = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => r * cols + c).filter((i) => i < paneCount).map((i) => `pane-${i}`),
  );
  return (
    <View style={{ flex: 1 }}>
      {ids.map((row) => (
        <View style={{ flex: 1, flexDirection: "row" }}>
          {row.map((id) => <Pane id={id} />)}
        </View>
      ))}
    </View>
  );
}

function App() {
  keymap.bind("mod+k", () => { palette.set(!palette()); log("shortcut mod+k"); }, { when: "always" });
  keymap.bind("mod+w", () => log("shortcut mod+w"), { when: "always" });
  for (let i = 1; i <= 9; i++)
    keymap.bind(`mod+${i}`, () => { if (i <= tabs.length) switchTab(i - 1); log(`shortcut mod+${i}`); }, { when: "always" });
  return (
    <View style={{ flex: 1, backgroundColor: "#151515" }}>
      <View style={{ height: 34, flexDirection: "row", alignItems: "center", gap: 4, paddingLeft: 80 }}>
        {tabs.map((name, i) => (
          <Text
            onPress={() => switchTab(i)}
            style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 6, color: "#dddddd",
              backgroundColor: active() === i ? "#333333" : "transparent" }}
          >
            {name}
          </Text>
        ))}
        <Popover
          offset={6}
          trigger={<Text style={{ color: "#dddddd", paddingHorizontal: 10 }}>Palette</Text>}
          popupClass="w-72 gap-1 rounded-lg bg-white p-3 shadow-lg"
        >
          <Text>Command palette (native popover above the WebView)</Text>
        </Popover>
      </View>
      <View style={{ flex: 1 }}>
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, visibility: active() === 0 ? "visible" : "hidden" }}>
          <Grid />
        </View>
        <View style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, visibility: active() === 1 ? "visible" : "hidden" }}>
          {webMounted() && webImpl.startsWith("scheme") ? (
            <SigoWeb root={webDir} mode={webImpl === "scheme-src" ? "src" : "html"} style={{ flex: 1 }}
              onLoad={() => log(`sigo-web onLoad +${Date.now() - webOpenRequestedAt}ms since open request`)} />
          ) : webMounted() ? (
            <WebView
              onError={(e) => log(`web error ${e.code ?? ""} ${e.message}`)}
              ref={(r) => { web = r; }}
              src={webUrl}
              style={{ flex: 1 }}
              onLoadStart={() => log("web loadStart")}
              onLoad={() => {
                log(`web load +${Date.now() - webOpenRequestedAt}ms since open request`);
                // nsh adds user scripts after the first navigation has started, so the first document may lack them: inject late then.
                if (g4) setTimeout(() => {
                  web?.evaluate(g4Script + "; window.__g4ready && window.__g4ready(); String(window.__g4loaded)", { timeout: 5000 })
                    .then((r) => log(`g4 inject ${String(r.value)}`), (e) => log(`g4 inject failed ${e?.code ?? ""} ${e?.message ?? e}`));
                }, 500);
                // Round 2 focus check: the user was editing before switching away.
                if (Sigo.env("SIGO_POC_WEB_AUTOFOCUS") === "1") web?.injectJavaScript("window.sigoEditor && window.sigoEditor.commands.focus('end')");
                setTimeout(() => {
                  web?.evaluate("JSON.stringify({ origin: performance.timeOrigin, fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null, dcl: performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd ?? null, load: performance.getEntriesByType('navigation')[0]?.loadEventEnd ?? null })", { timeout: 3000 })
                    .then((r) => log(`web timing requestedAt=${webOpenRequestedAt} ${String(r.value)}`), (e) => log(`web timing failed ${e?.code ?? e}`));
                }, 1000);
              }}
              injectedJavaScriptBeforeContentLoaded={(webProbe ? probeScript : "") + (webKeepSel ? keepSelectionScript : "") + (g4 ? g4Script : "") || undefined}
              onMessage={(e) => {
                log(`web message ${e.data}`);
                g4OnMessage(String(e.data));
                const m = String(e.data).match(/"kind":"visible","at":([\d.]+)/);
                if (m && switchAt) log(`web switch visible +${(Number(m[1]) - switchAt).toFixed(1)}ms (switch ${switchAt})`);
                // Shared sign-in: once the page's bridge listener is up, hand it the natively held session token.
                if (String(e.data).includes('"kind":"ready"')) web?.postMessage(JSON.stringify({ kind: "session", token: Sigo.sessionToken() }));
              }}
            />
          ) : null}
        </View>
        {palette() ? (
          <View style={{ position: "absolute", top: 40, left: 200, right: 200, padding: 16, borderRadius: 10,
            backgroundColor: "#fffffff0", boxShadow: "0 6px 24px #0000004d" }}>
            <Text style={{ fontSize: 16, color: "#111" }}>Command palette (native, above the Web surface)</Text>
          </View>
        ) : null}
      </View>
    </View>
  );
}

log("app start");
if (g4 && Sigo.env("SIGO_POC_G4_DUMP") === "1") log(`g4 script dump ${JSON.stringify(g4Script)}`);
const statsEvery = Number(Sigo.env("SIGO_POC_STATS_MS") || "0");
if (statsEvery > 0)
  setInterval(() => {
    log(`stats ${Sigo.stats()}`);
    Sigo.resetStats();
  }, statsEvery);
mount(() => <Window id="main">{App}</Window>);
