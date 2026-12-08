import { devHome, sharedCoreStatus, stopSharedCore } from "./dev-core.ts";
import { listInstances, type DevInstance } from "./instances.ts";

// `pnpm dev:core status | stop`: status and explicit stop for the shared dev core (SIGO-161).
// Starting it needs no separate command: the first `pnpm dev` starts it if it is not running.

const USAGE = `Usage: pnpm dev:core <status | stop>

  status   Show whether the shared dev core is running and list active pnpm dev instances
  stop     Stop the shared dev core (connected instances disconnect until the next pnpm dev --dev-core)`;

const coreKinds = {
  daily: "daily core",
  shared: "shared dev core",
  isolated: "isolated core",
  explicit: "explicit core",
} as const;

function describe(instance: DevInstance): string {
  return `  ${instance.name} (${instance.branch})  ${instance.page}  pid ${instance.pid}  ${coreKinds[instance.core.kind]}`;
}

const home = devHome();
const command = process.argv.slice(2).find((argument) => argument !== "--");

if (command === "status") {
  const status = await sharedCoreStatus(home);
  console.log(
    status
      ? `Shared dev core is running: pid ${status.pid}, hc ${status.version}, ${home.socket}`
      : `Shared dev core is not running (${home.socket}). The next pnpm dev --dev-core will start it.`,
  );
  const instances = listInstances(home);
  const shared = instances.filter((instance) => instance.core.kind === "shared");
  const others = instances.filter((instance) => instance.core.kind !== "shared");
  console.log(shared.length ? "Connected instances:" : "No instances connected.");
  for (const instance of shared) console.log(describe(instance));
  if (others.length) {
    console.log("Instances connected to other cores:");
    for (const instance of others) console.log(describe(instance));
  }
} else if (command === "stop") {
  const connected = listInstances(home).filter((instance) => instance.core.kind === "shared");
  if (await stopSharedCore(home)) {
    console.log("Shared dev core stopped.");
    if (connected.length) {
      console.log("These instances are still running and need a fresh pnpm dev after reconnect:");
      for (const instance of connected) console.log(describe(instance));
    }
  } else console.log("Shared dev core was not running.");
} else {
  console.error(USAGE);
  process.exitCode = command === undefined || command === "help" ? 0 : 2;
}
