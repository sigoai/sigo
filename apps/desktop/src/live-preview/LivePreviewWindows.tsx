import { type Accessor, effect, nativeComponent, signal, Storage, token, untracked } from "nsh";
import { displays, Window } from "nsh/desktop";
import { type LivePreviewSnapshot, type LivePreviewWindowVm, SigoLivePreview } from "sigo-native";

import type { LivePreviewAction } from "./live-preview-copy.ts";
import {
  LIVE_PREVIEW_MIN_SIZE,
  parsePreviewSize,
  placePreview,
  type Size,
} from "./live-preview-placement.ts";
import { LIVE_PREVIEW_HEADER_HEIGHT, LivePreviewFrame } from "./LivePreviewFrame.tsx";

const SIZE_STORAGE_KEY = "sigo.livePreview.size";

const NativePage = nativeComponent<{
  readonly previewId: string;
  readonly visible: boolean;
  readonly radius: number;
}>("sigo.livePreview", { props: ["previewId", "visible", "radius"] });

const keptSize = signal<Size>(parsePreviewSize(null));
void Storage.getItem(SIZE_STORAGE_KEY)
  .then((raw) => keptSize.set(parsePreviewSize(raw)))
  .catch(() => {
    // The first size is fine without storage.
  });

function keepSize({ width, height }: Size): void {
  const kept = keptSize();
  if (width === kept.width && height === kept.height) return;
  keptSize.set({ width, height });
  void Storage.setItem(SIZE_STORAGE_KEY, JSON.stringify({ width, height })).catch(() => {
    // This run still keeps the size.
  });
}

/** Whether `id` is a window of a Live Preview. Native names them. */
export function isLivePreviewWindow(id: string): boolean {
  return id.startsWith("live-preview-");
}

export interface LivePreviewWindowsProps {
  readonly previews: Accessor<LivePreviewSnapshot>;
  readonly onOpenMainWindow: () => void;
}

/** One window for each open Live Preview (Decision 0172). None comes back after a restart. */
export function LivePreviewWindows(props: LivePreviewWindowsProps) {
  return (
    <Each of={props.previews().windows} key={(preview) => preview.id}>
      {(preview, index) => (
        <LivePreviewWindow
          preview={preview}
          others={untracked(index)}
          onOpenMainWindow={props.onOpenMainWindow}
        />
      )}
    </Each>
  );
}

function placement(others: number) {
  const main = Window.get("main")?.state();
  const workbench = main?.visible && main.display ? main : undefined;
  const screens = displays();
  const display = workbench?.display ?? screens.find((screen) => screen.primary) ?? screens[0];
  const size = untracked(keptSize);
  if (!display) return { size, position: "center" as const };
  const area = display.visibleBounds;
  return placePreview(size, area, workbench?.bounds ?? area, others);
}

function LivePreviewWindow(props: {
  readonly preview: Accessor<LivePreviewWindowVm>;
  readonly others: number;
  readonly onOpenMainWindow: () => void;
}) {
  const { id, focusRequest } = untracked(props.preview);
  const place = untracked(() => placement(props.others));
  let lastFocusRequest = focusRequest;
  effect(() => {
    const request = props.preview().focusRequest;
    if (request === lastFocusRequest) return;
    lastFocusRequest = request;
    Window.get(id)?.focus();
  });

  const act = (action: LivePreviewAction) => {
    if (action === "tryAgain") {
      SigoLivePreview.tryAgain(id);
      return;
    }
    props.onOpenMainWindow();
    const opened =
      action === "openTerminal" ? SigoLivePreview.openTerminal(id) : SigoLivePreview.openBot(id);
    void opened.catch(() => {
      // The main window is in front and shows the state of its computer.
    });
  };

  return (
    <Window
      id={id}
      open
      title={props.preview().title}
      onOpenChange={({ open }) => {
        if (!open) SigoLivePreview.close(id);
      }}
      titleBar={{
        style: "hidden",
        height: LIVE_PREVIEW_HEADER_HEIGHT,
        controlsOffset: { x: 18, y: 16 },
      }}
      defaultSize={place.size}
      defaultPosition={place.position}
      minSize={LIVE_PREVIEW_MIN_SIZE}
      onBoundsChange={({ bounds }) => {
        // A window that fills the screen says nothing about the size the person likes.
        if (Window.get(id)?.state()?.mode === "normal") keepSize(bounds.size);
      }}
      movable
      closable
      closeOnPress
    >
      {() => (
        <LivePreviewFrame
          preview={props.preview}
          page={(shown) => (
            <NativePage
              previewId={id}
              visible={shown()}
              radius={token("radius-card")}
              class="absolute inset-0"
            />
          )}
          onBack={() => SigoLivePreview.back(id)}
          onForward={() => SigoLivePreview.forward(id)}
          onReload={() => SigoLivePreview.reload(id)}
          onAction={act}
        />
      )}
    </Window>
  );
}
