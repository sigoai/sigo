// The renderer and the control machine from crates/sigo-web-bindings, for the main thread. Nothing is
// downloaded until `loadBindings()` runs. The interface is wasm/sigo_web_bindings.d.ts.
type Glue = typeof import("../wasm/sigo_web_bindings.js");

export type {
  ClosedPlace,
  CloseNotice,
  ControlState,
  DividerMove,
  LayoutScene,
  LeaseOwner,
  PaneDrop,
  PaneDropTarget,
  PaneMove,
  PhysicalKey,
  PointerRules,
  RendererBackend,
  SearchMatches,
  SplitDivider,
  SplitGeometry,
  SplitRect,
  SplitSizes,
  TakeOutcome,
  TerminalAction,
  TerminalFile,
  TerminalLink,
  TerminalMachine,
  TerminalRenderer,
  TerminalSelection,
  WheelOutcome,
} from "../wasm/sigo_web_bindings.js";

/** The input rules shared with Desktop. */
export type InputRules = Pick<
  Glue,
  "encodeTextPaste" | "lineEditBytes" | "physicalKey" | "routeKey" | "routeText"
>;

/** Where the panes and dividers of a tab are, shared with Desktop. */
export type SplitRules = Pick<Glue, "DividerMove" | "paneDrop" | "solveSplits">;

export type Bindings = InputRules &
  SplitRules &
  Pick<
    Glue,
    | "LayoutScene"
    | "PointerRules"
    | "SearchMatches"
    | "TerminalMachine"
    | "TerminalRenderer"
    | "TerminalSelection"
    | "linkAt"
    | "maxLoadedMatches"
  >;

let loading: Promise<Bindings> | undefined;

/** Download and start the engine. Later calls share the first one; after a failure the next call retries. */
export function loadBindings(): Promise<Bindings> {
  loading ??= start().catch((cause: unknown) => {
    loading = undefined;
    throw new Error("The Sigo Web terminal engine did not load.", { cause });
  });
  return loading;
}

async function start(): Promise<Bindings> {
  const glue = await import("../wasm/sigo_web_bindings.js");
  await glue.default();
  return glue;
}

/** The backend to pass to `TerminalRenderer.create`, or `undefined` when this browser can use neither. */
export async function preferredBackend(): Promise<"webgpu" | "webgl2" | undefined> {
  // A browser can expose `navigator.gpu` and still have no adapter.
  if ("gpu" in navigator && (await navigator.gpu.requestAdapter())) return "webgpu";
  const context = new OffscreenCanvas(1, 1).getContext("webgl2");
  // A browser keeps only a few contexts, and this one is not needed any more.
  context?.getExtension("WEBGL_lose_context")?.loseContext();
  return context ? "webgl2" : undefined;
}
