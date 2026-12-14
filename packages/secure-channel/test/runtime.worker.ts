import { runRuntimeSmoke } from "./runtime-smoke.ts";

void runRuntimeSmoke().then(
  (message) => self.postMessage({ message }, { transfer: [] }),
  (error: unknown) => self.postMessage({ error: String(error) }, { transfer: [] }),
);
