/** Records phase boundaries in test builds; events carry only tab identity and timing. */
export function sceneTiming(
  node: Element | null | undefined,
  phase: string,
  started?: number,
  ended?: number,
) {
  if (import.meta.env.VITE_SIGO_TEST_HOOKS !== "1") return;
  const panel = node?.closest<HTMLElement>(".workspace-tree");
  if (!panel) return;
  const now = ended ?? performance.now();
  document.dispatchEvent(
    new CustomEvent("sigo:test:scene-timing", {
      detail: {
        phase,
        tabId: panel.dataset.sceneTab,
        target: panel.dataset.sceneSpace,
        at: performance.timeOrigin + now,
        ...(started !== undefined && { duration: now - started }),
      },
    }),
  );
}
