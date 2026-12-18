// PROTOTYPE (SIGO-1041): Sigo desktop workbench shell on nsh. Shell UI only (tabs, pane chrome,
// palette, Web surface host); terminal bytes, VT, rendering and input live in Rust (`sigo-native`).
import { gpuView, keymap, mount, nativeComponent, type NativeComponentRef, signal, Text, View, WebView, type WebViewRef } from "nsh";
import { Popover } from "nsh/base";
import { Window } from "nsh/desktop";
import { Sigo } from "sigo-native";

const PaneGpu = gpuView<{ paneId: string }>("sigo/pane", { props: ["paneId"] });
const PaneInput = nativeComponent<{ paneId: string }>("sigo.input", { props: ["paneId"] });

const paneCount = Number(Sigo.env("SIGO_POC_PANES") || "1");
const webDir = Sigo.env("SIGO_POC_WEB_DIR");
const webUrl = webDir ? Sigo.serve(webDir) + (Sigo.env("SIGO_POC_WEB_PATH") || "/") : Sigo.env("SIGO_POC_WEB_URL") || "about:blank";
const startTab = Number(Sigo.env("SIGO_POC_TAB") || "0");
const tabs = ["Terminals", "Web"] as const;
const active = signal(startTab);
const palette = signal(false);
// First Web surface opens lazily (SIGO_POC_WEB_LAZY=1) so its open time can be measured from the request.
const webLazy = Sigo.env("SIGO_POC_WEB_LAZY") === "1";
const webMounted = signal(!webLazy || startTab === 1);
let webOpenRequestedAt = webLazy ? 0 : Date.now();
let web: WebViewRef | undefined;
const probe = (why: string) => {
  web?.evaluate("typeof window.sigoProbe === 'function' ? window.sigoProbe() : JSON.stringify({ title: document.title, root: document.getElementById('root')?.childElementCount ?? null, hasFocus: document.hasFocus(), active: document.activeElement?.tagName })", { timeout: 3000 })
    .then((r) => log(`probe ${why} ${String(r.value)}`), (e) => log(`probe ${why} failed ${e?.code ?? e}`));
};
const switchTab = (i: number) => {
  if (i === 1 && !webMounted()) { webOpenRequestedAt = Date.now(); log("web open requested"); webMounted.set(true); }
  if (active() === 1 && i !== 1) probe("leave-web");
  active.set(i);
  if (i === 1) setTimeout(() => probe("enter-web"), 300);
};
const log = (msg: string) => console.log(`[sigo-poc] ${Date.now()} ${msg}`);

function Pane(props: { id: string }) {
  let input!: NativeComponentRef;
  if (props.id === "pane-0") setTimeout(() => input.command("focus", {}), 300);
  return (
    <View style={{ flex: 1, margin: 2, borderRadius: 6, overflow: "hidden", backgroundColor: "#1e1e1e" }}>
      <View style={{ height: 22, paddingLeft: 8, justifyContent: "center", backgroundColor: "#2a2a2a" }}>
        <Text style={{ fontSize: 11, color: "#bbbbbb" }}>{props.id}</Text>
      </View>
      <PaneGpu paneId={props.id} style={{ flex: 1 }}>
        <PaneInput ref={input} paneId={props.id} style={{ flex: 1 }} />
      </PaneGpu>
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
          {webMounted() ? (
            <WebView
              ref={(r) => { web = r; }}
              src={webUrl}
              style={{ flex: 1 }}
              onLoadStart={() => log("web loadStart")}
              onLoad={() => {
                log(`web load +${Date.now() - webOpenRequestedAt}ms since open request`);
                setTimeout(() => {
                  web?.evaluate("JSON.stringify({ origin: performance.timeOrigin, fcp: performance.getEntriesByName('first-contentful-paint')[0]?.startTime ?? null, dcl: performance.getEntriesByType('navigation')[0]?.domContentLoadedEventEnd ?? null, load: performance.getEntriesByType('navigation')[0]?.loadEventEnd ?? null })", { timeout: 3000 })
                    .then((r) => log(`web timing requestedAt=${webOpenRequestedAt} ${String(r.value)}`), (e) => log(`web timing failed ${e?.code ?? e}`));
                }, 1000);
              }}
              onMessage={(e) => {
                log(`web message ${e.data}`);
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
const statsEvery = Number(Sigo.env("SIGO_POC_STATS_MS") || "0");
if (statsEvery > 0)
  setInterval(() => {
    log(`stats ${Sigo.stats()}`);
    Sigo.resetStats();
  }, statsEvery);
mount(() => <Window id="main">{App}</Window>);
