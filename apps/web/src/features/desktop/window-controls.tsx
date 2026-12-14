import { useEffect, useState } from "react";

import type { DesktopWorkbench } from "./desktop-workbench.ts";

/**
 * Windows window controls (`titleBar: "custom"`): drawn by the page so they share the 44px title line's
 * centerline and icon buttons with the rail toggles, and sit under the modal scrim like the rest of the page.
 */
export function WindowControls({ desktop }: { readonly desktop: DesktopWorkbench | undefined }) {
  const controls = desktop?.titleBar === "custom" ? desktop.windowControls : undefined;
  const [maximized, setMaximized] = useState(false);
  useEffect(() => {
    if (!controls) return;
    const lifetime = new AbortController();
    void controls.maximized().then((value) => {
      if (!lifetime.signal.aborted) setMaximized(value === true);
    });
    const stop = controls.onMaximizedChange((value) => setMaximized(value === true));
    return () => {
      lifetime.abort();
      stop();
    };
  }, [controls]);
  if (!controls) return null;
  const maximizeLabel = maximized ? "Restore" : "Maximize";
  return (
    <div className="window-controls" data-slot="window-controls">
      <button
        type="button"
        className="window-control"
        aria-label="Minimize"
        title="Minimize"
        onClick={() => controls.run("minimize")}
      >
        <WindowIcon d="M4 8h8" />
      </button>
      <button
        type="button"
        className="window-control"
        aria-label={maximizeLabel}
        title={maximizeLabel}
        onClick={() => controls.run("toggle-maximize")}
      >
        <WindowIcon
          d={
            maximized
              ? "M5.5 6.5h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1zM6.5 4.5h5a2 2 0 0 1 2 2v5"
              : "M5 4h6a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"
          }
        />
      </button>
      <button
        type="button"
        className="window-control"
        data-close=""
        aria-label="Close"
        title="Close"
        onClick={() => controls.run("close")}
      >
        <WindowIcon d="M4.5 4.5l7 7M11.5 4.5l-7 7" />
      </button>
    </div>
  );
}

/** Same 16px line-icon style as the Files rail toggle. */
function WindowIcon({ d }: { readonly d: string }) {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={d} />
    </svg>
  );
}
