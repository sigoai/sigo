import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = process.env.RELEASE_TEST_STATE;
const baselinePath = join(directory, "baseline.json");
const statePath = (environment) => join(directory, `${environment}.json`);
const readEnvironment = (environment) => JSON.parse(readFileSync(statePath(environment), "utf8"));
const record = (event) => appendFileSync(join(directory, "events"), `${event}\n`);
const recordLock = (event) => appendFileSync(join(directory, "lock-events"), `${event}\n`);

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
  if (command === "d1" && action === "execute") {
    if (existsSync(join(directory, "registry-unavailable"))) throw new Error("Query failed");
    const count = existsSync(join(directory, "no-workspaces")) ? 0 : 1;
    console.log(JSON.stringify([{ success: true, results: [{ count }] }]));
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
    const version = `new-${target}`;
    state[target] = {
      sha: "2222222222222222222222222222222222222222",
      version: existsSync(join(directory, `replace-on-deploy-${environment}-${target}`))
        ? `unexpected-${target}`
        : version,
      deployment: (current?.deployment ?? 0) + 1,
      previous: current,
    };
    writeFileSync(statePath(environment), JSON.stringify(state));
    const output = process.env.WRANGLER_OUTPUT_FILE_PATH;
    if (output && !existsSync(join(directory, `omit-deploy-output-${environment}-${target}`))) {
      const worker = options[options.indexOf("--name") + 1];
      const deployed = {
        type: "deploy",
        version: 1,
        worker_name: worker,
        version_id: version,
        wrangler_environment: environment,
      };
      appendFileSync(output, `${JSON.stringify(deployed)}\n`);
    }
    return;
  }
  if (command === "rollback") {
    let version = current.previous;
    if (action !== "--env") {
      version = current;
      while (version && version.version !== action) {
        version = version.previous;
      }
    }
    if (!version) throw new Error("No matching version");
    if (existsSync(join(directory, `rollback-blocked-${target}`)))
      throw new Error("Rollback failed");
    record(`rollback ${environment} ${target}`);
    state[target] = {
      ...version,
      deployment: current.deployment + 1,
      previous: current,
    };
    writeFileSync(statePath(environment), JSON.stringify(state));
    return;
  }
  throw new Error(`Unexpected Wrangler operation: ${command}`);
}

/** The S3 API of R2 for one object: conditional writes, and ages as R2 reports them. */
function lockObject(url, { method, headers, body }) {
  if (!headers.Authorization.startsWith("AWS4-HMAC-SHA256 Credential=token-id/"))
    return new Response(null, { status: 403 });
  if (existsSync(join(directory, "lock-unavailable"))) return new Response(null, { status: 403 });
  const key = basename(url.pathname);
  const path = join(directory, key);
  const held = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
  if (method === "GET") {
    if (!held) return new Response(null, { status: 404 });
    return new Response(held.body, {
      headers: {
        etag: held.etag,
        date: new Date().toUTCString(),
        "last-modified": new Date(Date.now() - (held.ageMs ?? 0)).toUTCString(),
      },
    });
  }
  if (method === "DELETE") {
    rmSync(path, { force: true });
    recordLock(`unlock ${key}`);
    return new Response(null, { status: 204 });
  }
  const allowed = headers["if-match"] ? held?.etag === headers["if-match"] : !held;
  if (!allowed) return new Response(null, { status: 412 });
  writeFileSync(path, JSON.stringify({ body, etag: `"${JSON.parse(body).token}"` }));
  recordLock(`lock ${key}`);
  return new Response(null, { status: 200 });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  wrangler();
} else {
  // Run bounded retries at fixture speed while keeping asynchronous scheduling.
  const schedule = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay, ...args) =>
    schedule(callback, Math.min(delay, 5), ...args);

  globalThis.fetch = async (value, options) => {
    const url = new URL(value);
    if (url.pathname.endsWith("/tokens/verify")) {
      // Like a token of a person: the account does not know it.
      return url.pathname.includes("/accounts/")
        ? new Response(null, { status: 401 })
        : Response.json({ success: true, result: { id: "token-id", status: "active" } });
    }
    if (url.hostname.endsWith(".r2.cloudflarestorage.com")) return lockObject(url, options);
    if (
      url.hostname === "api.cloudflare.com" &&
      url.pathname.endsWith("/sigo-release-state/objects/production.json")
    ) {
      if (options?.headers.Authorization === "Bearer fixture-staging-edit") {
        return new Response(null, { status: 403 });
      }
      if (options?.method === "PUT") {
        if (options?.headers.Authorization === "Bearer fixture-read-only") {
          return new Response(null, { status: 403 });
        }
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

    const rollback = url.pathname.match(
      /\/sigo-release-state\/objects\/rollback-(staging|production)\.json$/,
    );
    if (url.hostname === "api.cloudflare.com" && rollback) {
      const [, environment] = rollback;
      const key = `rollback-${environment}.json`;
      const path = join(directory, key);
      if (
        options?.headers.Authorization === "Bearer fixture-staging-edit" &&
        environment !== "staging"
      ) {
        return new Response(null, { status: 403 });
      }
      if (options?.method === "PUT") {
        if (options?.headers.Authorization === "Bearer fixture-read-only") {
          return new Response(null, { status: 403 });
        }
        const update = JSON.parse(options.body);
        if (
          existsSync(join(directory, `record-write-blocked-${environment}`)) ||
          (update.restoring === null &&
            existsSync(join(directory, `record-finalize-blocked-${environment}`)))
        ) {
          return new Response(null, { status: 503 });
        }
        writeFileSync(path, options.body);
        return Response.json({ success: true, result: { key } });
      }
      return existsSync(path)
        ? new Response(readFileSync(path))
        : new Response(null, { status: 404 });
    }

    if (url.hostname === "api.cloudflare.com") {
      if (url.pathname.endsWith("/sigo-workspace-drills/objects/limits"))
        return Response.json({
          rows: existsSync(join(directory, "new-capacity")) ? 2000 : 1000,
          rooms: 12,
          bytes: 200000,
        });
      const archive = url.pathname.match(
        /\/sigo-workspace-drills\/objects\/(archive-[a-f0-9-]{36})$/u,
      );
      if (archive)
        return existsSync(join(directory, "missing-archive"))
          ? new Response(null, { status: 404 })
          : new Response(readFileSync(join(directory, archive[1])));
      const drill = url.pathname.match(
        /\/sigo-workspace-drills\/objects\/(small|full|capacity|release)(?:-[0-9a-f]{40})?$/u,
      );
      if (drill)
        return existsSync(join(directory, "missing-drills"))
          ? new Response(null, { status: 404 })
          : new Response(readFileSync(join(directory, drill[1] + ".json")));
      const coverage = url.pathname.match(
        /\/sigo-workspace-coverage(-staging)?\/objects\/coverage.json$/u,
      );
      if (coverage && existsSync(join(directory, "missing-coverage")))
        return new Response(null, { status: 404 });
      if (coverage)
        return Response.json({
          environment: coverage[1] ? "staging" : "production",
          ready: true,
          capturedAt: Date.now() - (existsSync(join(directory, "stale-coverage")) ? 900000 : 0),
        });
      if (url.pathname.endsWith("/sigo-release-state/objects")) {
        if (existsSync(join(directory, "release-bucket-missing"))) {
          return new Response(null, { status: 404 });
        }
        const result = ["production.json", "rollback-production.json", "rollback-staging.json"]
          .filter((key) =>
            existsSync(key === "production.json" ? baselinePath : join(directory, key)),
          )
          .map((key) => ({ key }));
        return Response.json({ success: true, result });
      }
      if (
        options?.headers.Authorization === "Bearer fixture-staging-edit" &&
        !url.pathname.includes("-staging/")
      ) {
        return new Response(null, { status: 403 });
      }
      const version = url.pathname.match(
        /\/workers\/scripts\/sigo-(relay|server)(-staging)?\/versions\/([^/]+)$/,
      );
      if (version) {
        const [, target, staging, id] = version;
        let current = readEnvironment(staging ? "staging" : "production")[target];
        while (current && current.version !== id) current = current.previous;
        if (current?.version !== id) return new Response(null, { status: 404 });
        return Response.json({
          success: true,
          result: {
            resources: {
              bindings: [
                { name: "DB", type: "d1", id: "database" },
                { name: "SIGO_RELEASE_SHA", type: "plain_text", text: current.sha },
                ...(target === "server" && !existsSync(join(directory, "unfenced-" + id))
                  ? [{ name: "SIGO_WORKSPACE_ISOLATION", type: "plain_text", text: "1" }]
                  : []),
              ],
            },
          },
        });
      }
      const match = url.pathname.match(
        /\/workers\/scripts\/sigo-(relay|server|web)(-staging)?\/deployments$/,
      );
      if (match) {
        const [, target, staging] = match;
        const environment = staging ? "staging" : "production";
        if (
          existsSync(join(directory, "deployment-read-unavailable")) ||
          existsSync(join(directory, `deployment-read-unavailable-${environment}-${target}`))
        ) {
          return new Response(null, { status: 403 });
        }
        let current = readEnvironment(environment)[target];
        if (!current) return new Response(null, { status: 404 });
        const stale = join(directory, `stale-${environment}-${current.version}`);
        if (current.previous && existsSync(stale)) {
          rmSync(stale);
          current = current.previous;
        }
        return Response.json({
          success: true,
          result: {
            deployments: [
              {
                id: `deployment-${current.deployment}`,
                versions: [{ version_id: current.version, percentage: 100 }],
              },
            ],
          },
        });
      }
      if (url.pathname.endsWith("/workers/scripts")) {
        const result = ["staging", "production"].flatMap((environment) =>
          Object.keys(readEnvironment(environment)).map((target) => ({
            id: `sigo-${target}${environment === "staging" ? "-staging" : ""}`,
          })),
        );
        return Response.json({ success: true, result });
      }
      throw new Error(`Unexpected Cloudflare operation: ${url.pathname}`);
    }

    const environment = url.hostname.endsWith("staging.sigo.sh") ? "staging" : "production";
    const domain = environment === "staging" ? "staging.sigo.sh" : "sigo.sh";
    const target = { [`relay.${domain}`]: "relay", [`api.${domain}`]: "server", [domain]: "web" }[
      url.hostname
    ];
    if (target && ["/version", "/version.json"].includes(url.pathname)) {
      const state = readEnvironment(environment);
      if (
        existsSync(join(directory, "mutate-on-web-probe")) &&
        environment === "production" &&
        target === "web"
      ) {
        state.web.deployment++;
        writeFileSync(statePath(environment), JSON.stringify(state));
      }
      return state[target]
        ? Response.json({ sha: state[target].sha })
        : new Response(null, { status: 404 });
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
    if (
      target === "relay" &&
      url.pathname.startsWith("/v2/environments/") &&
      url.pathname.endsWith("/client")
    )
      return new Response(null, { status: 426 });
    if (target === "web" && url.pathname === "/") {
      record(`smoke ${environment} web`);
      const state = readEnvironment(environment);
      const deployed = state.web?.version;
      if (existsSync(join(directory, `redeploy-during-smoke-${environment}-${deployed}`))) {
        state.web.deployment++;
        writeFileSync(statePath(environment), JSON.stringify(state));
      }
      const failed = existsSync(join(directory, `unhealthy-${environment}-${deployed}`));
      return new Response(null, { status: failed ? 503 : 200 });
    }
    throw new Error(`Unexpected request: ${url.origin}${url.pathname}`);
  };
}
