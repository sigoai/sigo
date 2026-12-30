#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

import { shaSchema } from "./plan.ts";
import { profiles } from "./workspace-drills.ts";

const scenarios = z.enum([
  "write",
  "migration",
  "empty",
  "d1",
  "file",
  "revocation",
  "cursor",
  "offline",
  "undo",
]);
const scope = z.strictObject({
  schema: z.literal(1),
  profile: z.enum(profiles),
  environment: z.literal("isolated-staging"),
  run: z.uuid(),
  candidate: shaSchema,
  seed: z.uint32(),
});
const incident = scope.extend({ scenario: scenarios, incidentId: z.uuid() });
const client = z.strictObject({
  workspaceId: z.uuid(),
  key: z.string().regex(/^[A-Z][A-Z0-9]*$/u),
  token: z.string().min(1),
  origin: z.url(),
});
type Client = z.infer<typeof client>;
type Cli = (args: string[], session: Client) => unknown;
type Site = (phase: string, input: object) => unknown;

function checkOrigin(session: Client, run: string) {
  const url = new URL(session.origin);
  if (
    url.protocol !== "https:" ||
    url.origin !== session.origin ||
    !url.hostname.startsWith(run + ".drill.")
  )
    throw new Error("Unexpected staging client target");
}

function probe(session: Client, id: string, cli: Cli) {
  const workspace = z.object({ id: z.literal(id) });
  z.object({ workspace, cache: z.null(), tasks: z.array(z.unknown()) }).parse(
    cli(["task", "list"], session),
  );
  const read = Date.now();
  const title = "Recovery check " + crypto.randomUUID();
  const task = z.object({ identifier: z.string().min(1), title: z.literal(title) });
  const confirmed = z
    .object({ queued: z.literal(false), task })
    .parse(cli(["task", "create", title], session));
  const write = Date.now();
  const { identifier } = confirmed.task;
  z.object({
    workspace,
    cache: z.null(),
    task: task.extend({ identifier: z.literal(identifier) }),
  }).parse(cli(["task", "view", identifier], session));
  const reconnect = Date.now();
  const receipt = createHash("sha256")
    .update(JSON.stringify([id, identifier, title, read, write, reconnect]))
    .digest("hex");
  return { read, write, reconnect, receipt };
}

export function driveStage(phase: string, raw: unknown, site: Site, cli: Cli) {
  const base = scope.strip().parse(raw);
  const namespace = "drill-" + base.run;
  const call = (action: string, input: object) => site(action, { ...input, namespace });
  if (phase === "provision") {
    const request = scope.parse(raw);
    const resources = Object.fromEntries(
      [
        "db",
        "service",
        "relay",
        "operator",
        "backup",
        "files",
        "points",
        "audit",
        "identities",
        "coverage",
        "cloud",
        "explainers",
      ].map((role) => [role, namespace + "-" + role]),
    );
    const proof = z
      .object({
        namespace: z.literal(namespace),
        run: z.literal(base.run),
        candidate: z.literal(base.candidate),
        environment: z.literal(base.environment),
        synthetic: z.literal(true),
        dedicatedResources: z.literal(true),
      })
      .parse(call("provision", { ...request, resources }));
    return {
      run: proof.run,
      candidate: proof.candidate,
      environment: proof.environment,
      synthetic: proof.synthetic,
      dedicatedResources: proof.dedicatedResources,
    };
  }
  if (phase === "cleanup" || phase === "purge") return call(phase, scope.parse(raw));
  const { scenario, incidentId } = incident.strip().parse(raw);
  if (base.profile === "small" && scenario !== "write")
    throw new Error("Unexpected small drill scenario");
  if (phase === scenario) return call("inject", incident.parse(raw));
  if (phase === "operate") {
    const input = incident
      .extend({
        statement: z.looseObject({
          environment: z.literal(base.environment),
          incidentId: z.literal(incidentId),
          workspaceId: z.uuid(),
          operationId: z.uuid(),
        }),
      })
      .parse(raw);
    if (input.statement["step"]) {
      const control = client.parse(call("control", input));
      if (control.workspaceId === input.statement.workspaceId)
        throw new Error("Overlapping control");
      checkOrigin(control, base.run);
      probe(control, control.workspaceId, cli);
    }
    return call(phase, input);
  }
  if (phase !== "edit" && phase !== "verify") throw new Error("Unexpected drill phase");
  if (phase === "edit" && scenario !== "undo") throw new Error("Unexpected intervening edit");
  const input = incident.extend({ workspaceId: z.uuid() }).parse(raw);
  const session = client.parse(call("client", input));
  checkOrigin(session, base.run);
  if (session.workspaceId !== input.workspaceId) throw new Error("Wrong client scope");
  const result = probe(session, input.workspaceId, cli);
  if (phase === "edit") {
    return null;
  }
  const observed = z.record(z.string(), z.unknown()).parse(call("verify", input));
  return { ...observed, cli: result };
}

if (import.meta.main) {
  const home = homedir();
  const tools = join(home, ".sigo-drill");
  function execute(
    file: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    input: string,
    timeout: number,
  ) {
    return JSON.parse(
      execFileSync(join(tools, file), args, {
        env,
        input,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "ignore"],
        maxBuffer: 1048576,
        timeout,
        killSignal: "SIGKILL",
      }),
    ) as unknown;
  }
  try {
    const result = driveStage(
      z.string().parse(process.argv[2]),
      JSON.parse(readFileSync(0, "utf8")),
      (phase, input) =>
        execute(
          "site",
          [phase],
          { HOME: home, PATH: process.env["PATH"] },
          JSON.stringify(input),
          phase === "purge" ? 86390000 : 7190000,
        ),
      (args, session) => {
        const root = mkdtempSync(join(tmpdir(), "sigo-drill-"));
        try {
          return execute(
            "sigo",
            [...args, "--json"],
            {
              HOME: root,
              XDG_CONFIG_HOME: root,
              XDG_DATA_HOME: root,
              XDG_CACHE_HOME: root,
              XDG_STATE_HOME: root,
              HC_SOCKET: join(root, "unused.sock"),
              SIGO_CORE_SOCKETS: "[]",
              SIGO_STATE_DIR: join(root, "state"),
              SIGO_SERVICE_ORIGIN: session.origin,
              SIGO_TOKEN: session.token,
              SIGO_WORKSPACE: session.key,
            },
            "",
            60000,
          );
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      },
    );
    process.stdout.write(JSON.stringify(result));
  } catch {
    console.error("Staging driver failed. Verify private provisioning, client access and cleanup.");
    process.exitCode = 1;
  }
}
