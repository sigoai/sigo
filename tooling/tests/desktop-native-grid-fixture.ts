import { expect } from "@playwright/test";

import type { ProbeReading } from "./core-fixture.ts";
import type { NativeDesktopClient } from "./desktop-native-fixture.ts";

/**
 * Waits for mounted panes and real PTYs to agree on a stable grid. Panes must also be on screen and
 * drawn, unless `rendered` is false.
 */
export async function waitForStablePaneGrids(
  client: NativeDesktopClient,
  panes: readonly { paneId: string; probe: () => Promise<ProbeReading> }[],
  { rendered = true }: { readonly rendered?: boolean } = {},
): Promise<ProbeReading[]> {
  let readings: ProbeReading[] = [];
  let previous = "";
  let stableSince = 0;
  await expect
    .poll(
      async () => {
        const samples = await Promise.all(
          panes.map(async ({ paneId, probe }) => ({
            metrics: await client.paneMetrics(paneId),
            reading: await probe(),
          })),
        );
        if (
          !samples.every(
            ({ metrics, reading }) =>
              (!rendered ||
                (metrics.visible && metrics.renderThreadAlive && metrics.renderCount > 0)) &&
              metrics.cols === reading.grid[0] &&
              metrics.rows === reading.grid[1],
          )
        ) {
          previous = "";
          return false;
        }
        readings = samples.map(({ reading }) => reading);
        const current = JSON.stringify(readings.map(({ grid, winches }) => ({ grid, winches })));
        if (current !== previous) {
          previous = current;
          stableSince = Date.now();
        }
        // A single matching read may precede the next asynchronous native layout commit.
        return Date.now() - stableSince >= 500;
      },
      { timeout: 15_000, intervals: [100, 250] },
    )
    .toBe(true);
  return readings;
}
