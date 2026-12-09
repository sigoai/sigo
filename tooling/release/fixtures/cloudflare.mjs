import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = process.env.RELEASE_TEST_STATE;
const baselinePath = join(directory, "baseline.json");
const statePath = (environment) => join(directory, `${environment}.json`);
const readEnvironment = (environment) => JSON.parse(readFileSync(statePath(environment), "utf8"));
const record = (event) => appendFileSync(join(directory, "events"), `${event}\n`);

function wrangler() {
  const [, , exec, name, command, action, ...args] = process.argv;
  if (exec !== "exec" || name !== "wrangler") throw new Error("Unexpected command");
  const options = [action, ...args];
  const config = options[options.indexOf("--config") + 1];
  const environment = options[options.indexOf("--env") + 1];
  const target = basename(dirname(config));
  if (command === "d1" && action === "migrations") {
    if (
      basename(config) !== "wrangler.json" ||
      !existsSync(join(dirname(config), "migrations/0000_initial.sql"))
    ) {
      throw new Error("Expected migrations from the verified archive");
    }
    record(`migrations ${environment}`);
    return;
  }
  const state = readEnvironment(environment);
  const current = state[target];
  if (command === "deploy") {
    if (
      basename(config) !== "wrangler.json" ||
      !args.includes("--no-bundle") ||
      !args.includes("--no-autoconfig")
    ) {
      throw new Error("Expected pre-built deployment inputs from the verified archive");
    }
    record(`deploy ${environment} ${target}`);
    state[target] = {
      sha: "2222222222222222222222222222222222222222",
      version: `new-${target}`,
      previous: current,
    };
    writeFileSync(statePath(environment), JSON.stringify(state));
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
    if (existsSync(join(directory, `rollback-blocked-${target}`)))
      throw new Error("Rollback failed");
    record(`rollback ${environment} ${target}`);
    state[target] = { ...current.previous, previous: current };
    writeFileSync(statePath(environment), JSON.stringify(state));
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

    const environment = url.hostname.endsWith("staging.sigo.sh") ? "staging" : "production";
    const domain = environment === "staging" ? "staging.sigo.sh" : "sigo.sh";
    const target = { [`relay.${domain}`]: "relay", [`api.${domain}`]: "server", [domain]: "web" }[
      url.hostname
    ];
    if (target && ["/version", "/version.json"].includes(url.pathname)) {
      return Response.json({ sha: readEnvironment(environment)[target].sha });
    }
    if (target && url.pathname === "/.well-known/sigo") {
      return target === "server"
        ? Response.json({
            service: "sigo",
            version: 2,
            relay: `https://relay.${domain}/`,
            web: `https://${domain}/`,
          })
        : new Response(null, { status: 404 });
    }
    if (target === "server" && url.pathname.endsWith("/grant") && options?.method === "POST") {
      return new Response(null, { status: 401 });
    }
    if (target === "relay" && url.pathname.endsWith("/browser"))
      return new Response(null, { status: 426 });
    if (target === "web" && url.pathname === "/") {
      record(`smoke ${environment} web`);
      const failed = existsSync(
        join(directory, environment === "production" ? "unhealthy" : "staging-unhealthy"),
      );
      return new Response(null, { status: failed ? 503 : 200 });
    }
    throw new Error(`Unexpected request: ${url.origin}${url.pathname}`);
  };
}
