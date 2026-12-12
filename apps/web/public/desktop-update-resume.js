// Run from the SPA document before hydration can wait on a Workbench loader.
(() => {
  const updates = window.desktopWorkbench?.updates;
  if (!updates?.resumeFrame || !updates.frameShown) return;

  window.sigoDesktopUpdateResumed = (async () => {
    const frame = await updates.resumeFrame();
    if (!(frame?.png instanceof Uint8Array) || frame.png.byteLength > 4 * 1024 * 1024) return;

    const url = URL.createObjectURL(new Blob([frame.png], { type: "image/png" }));
    const image = document.createElement("img");
    image.id = "desktop-update-frame";
    image.alt = "";
    image.setAttribute("aria-hidden", "true");
    image.src = url;
    document.body.append(image);

    try {
      await image.decode();
      // Render the decoded image before asking Electron to reveal the hidden window.
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await updates.frameShown();
      if (typeof frame.tab !== "string" || !frame.tab) return;

      await new Promise((resolve) => {
        const activeTab = `.workbench-tree[data-scene-tab="${CSS.escape(frame.tab)}"]:not([hidden], [inert])`;
        const finish = () => {
          observer.disconnect();
          clearTimeout(timeout);
          resolve();
        };
        const settleWhenReady = () => {
          const panel = document.querySelector(activeTab);
          const expected = panel?.getAttribute("data-scene-expected");
          if (expected == null) return;
          const ready = panel.querySelectorAll(
            '.layout-pane:not([hidden], [inert]):is([data-pane-chrome="exit"], :has([data-update-frame-ready], [data-lost="true"], [data-slot="pane-card-chat"]))',
          );
          if (ready.length >= Number(expected)) finish();
        };
        const observer = new MutationObserver(settleWhenReady);
        const timeout = setTimeout(finish, 5_000);
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: [
            "data-update-frame-ready",
            "data-lost",
            "data-pane-chrome",
            "hidden",
            "inert",
          ],
        });
        settleWhenReady();
      });
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    } finally {
      image.remove();
      URL.revokeObjectURL(url);
    }
  })().catch(() => undefined);
})();
