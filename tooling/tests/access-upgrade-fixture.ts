import { spawn } from "node:child_process";
import { chmodSync } from "node:fs";
import { createServer, request } from "node:http";

// Model a worker without a storage fingerprint, or reject Access activation after real health.
const [failure, executable, argument, role, socket, config] = process.argv.slice(2);
if (
  (failure !== "missing-storage" && failure !== "activation-fails") ||
  !executable ||
  !argument ||
  (role !== "access" && (role !== "replica" || failure !== "missing-storage")) ||
  !socket ||
  !config
)
  throw new Error("Expected the passive worker fixture arguments.");
const upstream = `${socket}.real`;
const child = spawn(executable, [argument, role, upstream, config], {
  stdio: ["ignore", "inherit", "inherit", "ipc"],
});
const server = createServer((req, res) => {
  if (req.method !== "POST" || req.url !== "/health") {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "activation_rejected" }));
    return;
  }
  if (failure === "missing-storage") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ protocol: 1, role, storage: "" }));
    return;
  }
  const health = request(
    { socketPath: upstream, path: req.url, method: req.method },
    (response) => {
      res.writeHead(response.statusCode ?? 502, response.headers);
      response.pipe(res);
    },
  );
  health.on("error", () => res.writeHead(502).end());
  req.pipe(health);
});
child.on("message", (message: unknown) => {
  if (message !== "listening") return;
  server.listen(socket, () => {
    chmodSync(socket, 0o600);
    process.send?.("listening");
  });
});
child.once("exit", () => process.exit(0));
function close() {
  server.close();
  child.kill();
}
process.once("SIGTERM", close);
process.once("disconnect", close);
