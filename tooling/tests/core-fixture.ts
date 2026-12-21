// Shared core for terminal acceptance tests: when SIGO_TEST_HC is set, starts an isolated real core (temporary HOME/XDG, explicit HC_SOCKET) to run the probe;
// otherwise uses the protocol fixture to simulate the same t7 terminal. captureScreen reads text drawn by xterm onto the canvas.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { hcRunReceiptSchema, linkCoreMachine, startRealCore } from "./core-fixture/real-core.ts";
import { startProtocolFixture } from "./core-fixture/server.ts";
import { createFixtureState } from "./core-fixture/state.ts";
import type { StartCoreOptions } from "./core-fixture/types.ts";

const hc = process.env.SIGO_TEST_HC;

export {
  captureScreen,
  cleanUp,
  coreRpc,
  evidenceDir,
  expectStableVersion,
  layoutRpc,
  readProbe,
  seedSinglePaneSpace,
  SHOWN,
  stopCoreAndWait,
  waitForProcessesExit,
} from "./core-fixture/helpers.ts";
export { hcRunReceiptSchema, linkCoreMachine };
export type {
  FixtureAgent,
  FixtureMachineOption,
  ProbeMode,
  ProbeReading,
  StartCoreOptions,
} from "./core-fixture/types.ts";

/**
 * `socketPath` defaults to `<root>/core.sock`; place it under `<XDG_RUNTIME_DIR>/herdr-core/` for desktop local discovery.
 * `mode` sets the probe screen: `fullscreen` enters alt screen and enables SGR mouse reporting like vim; `link` draws an OSC 8 link on the second line.
 * `agent` applies to fixture only: t7 reports that state in the Agent projection.
 */
export async function startCore(
  root: string,
  name: string,
  socketPath = join(root, "core.sock"),
  options: StartCoreOptions = {},
) {
  if (hc) {
    return startRealCore(hc, root, name, socketPath, options);
  }
  mkdirSync(root, { mode: 0o700 });
  return startProtocolFixture(createFixtureState(root, name, options), socketPath);
}
