import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = process.env.RELEASE_TEST_STATE;
const productionPath = join(directory, "production.json");
const baselinePath = join(directory, "baseline.json");
const readProduction = () => JSON.parse(readFileSync(productionPath, "utf8"));
const record = (event) => appendFileSync(join(directory, "events"), `${event}\n`);

function wrangler() {
  const [, , exec, name, command, action, ...args] = process.argv;
  if (exec !== "exec" || name !== "wrangler") throw new Error("Unexpected command");
  const target = basename(process.cwd());
  if (command === "d1" && action === "migrations") return;
  const state = readProduction();
  const current = state[target];
  if (command === "deploy" && action === "--env") {
    state[target] = {
      sha: "2222222222222222222222222222222222222222",
      version: `new-${target}`,
      previous: current,
    };
    writeFileSync(productionPath, JSON.stringify(state));
    return;
  }
  if (command === "deployments" && action === "status" && args.includes("--json")) {
    process.stdout.write(
      JSON.stringify({ versions: [{ version_id: current.version, percentage: 100 }] }),
    );
    return;
  }
  if (command === "versions" && action === "view" && args.includes(current.version)) {
    process.stdout.write(
      JSON.stringify({
        resources: {
          bindings: [{ name: "SIGO_RELEASE_SHA", type: "plain_text", text: current.sha }],
        },
      }),
    );
    return;
  }
  if (command === "rollback" && (action === "--env" || action === current.previous?.version)) {
    if (!current.previous) throw new Error("No previous version");
    state[target] = { ...current.previous, previous: current };
    writeFileSync(productionPath, JSON.stringify(state));
    return;
  }
  throw new Error(`Unexpected Wrangler operation: ${command}`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  wrangler();
} else {
  globalThis.fetch = async (value, options) => {
    const url = new URL(value);
    if (
      url.hostname === "api.cloudflare.com" &&
      url.pathname.endsWith("/sigo-release-state/objects/production.json")
    ) {
      if (options?.method === "PUT") {
        if (existsSync(join(directory, "baseline-write-unavailable"))) {
          return new Response(null, { status: 503 });
        }
        record("baseline put");
        writeFileSync(baselinePath, options.body);
        return Response.json({ success: true, result: { key: "production.json" } });
      }
      if (existsSync(join(directory, "baseline-read-unavailable"))) {
        return new Response(null, { status: 503 });
      }
      return existsSync(baselinePath)
        ? new Response(readFileSync(baselinePath))
        : new Response(null, { status: 404 });
    }

    const target = { "relay.sigo.sh": "relay", "api.sigo.sh": "server", "sigo.sh": "web" }[
      url.hostname
    ];
    if (target && ["/version", "/version.json"].includes(url.pathname)) {
      return Response.json({ sha: readProduction()[target].sha });
    }
    if (target && url.pathname === "/.well-known/sigo") {
      return target === "server"
        ? Response.json({
            service: "sigo",
            version: 2,
            relay: "https://relay.sigo.sh/",
            web: "https://sigo.sh/",
          })
        : new Response(null, { status: 404 });
    }
    if (target === "server" && url.pathname.endsWith("/grant") && options?.method === "POST") {
      return new Response(null, { status: 401 });
    }
    if (target === "relay" && url.pathname.endsWith("/browser"))
      return new Response(null, { status: 426 });
    if (target === "web" && url.pathname === "/") {
      record("smoke web");
      const failed = existsSync(join(directory, "unhealthy"));
      return new Response(null, { status: failed ? 503 : 200 });
    }
    throw new Error(`Unexpected request: ${url.origin}${url.pathname}`);
  };
}
