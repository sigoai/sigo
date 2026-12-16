import { execFileSync } from "node:child_process";
import { createHash, createPublicKey } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import {
  followUpHash,
  followUpListSchema,
  followUpSigningBytes,
  normalizeFollowUpSignature,
  type FollowUpIntent,
} from "../../contexts/explainers/src/contract.ts";
import {
  DecidePublicationConsentRequest_Choice,
  ExplainerPublicationService,
} from "../../packages/daemon-protocol/src/index.ts";
import { coreRpc } from "./core-fixture.ts";
import { createDevice } from "./environment-client.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { connectProtoLoopbackDaemon, redeemProtoLocalOwnerCookie } from "./proto-backend/index.ts";
import { fixtureSecureChannel, withComputers } from "./remote-computer-fixture.ts";

test("a real isolated Host delivers signed work once and records explicit answers and revisions", async () => {
  const fixtureHost = process.env.SIGO_TEST_DELIVERY_HOST;
  test.skip(
    !process.env.SIGO_TEST_HC || !fixtureHost,
    "Requires an isolated real herdr-core and the Rust explainer_delivery_fixture example.",
  );
  test.setTimeout(210_000);
  await withComputers(
    async (fixture) => {
      const { service, account, id: environmentId, to, destinationSocket } = fixture;
      const stateDir = String(to.SIGO_STATE_DIR);
      const temp = realpathSync(String(to.HOME));
      const repo = join(temp, "test-repository");
      const bin = join(temp, "fixture-bin");
      mkdirSync(repo);
      mkdirSync(bin);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: repo, env: to, encoding: "utf8" });
      git("init", "-q");
      git(
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "--allow-empty",
        "-qm",
        "Initial fixture",
      );

      // Use the test-only Host wrapper for its injected Account reader. The real
      // native CLI running inside Core gets neither the test token nor Keychain access.
      const token = fixture.clientEnv(to).SIGO_TOKEN;
      if (!token) throw new Error("Fixture Account token missing");
      const credentialInput =
        JSON.stringify({
          service: service.origin.origin,
          account: account.accountId,
          bearer: token,
        }) + "\n";
      try {
        const host = { ...to, PATH: `${bin}:${to.PATH}` };
        const restartHost = () => fixture.restartDestination(host, fixtureHost, credentialInput);
        await restartHost();

        const device = await createDevice();
        const trusted = await fixtureSecureChannel(service, account, environmentId, device, true);
        try {
          expect((await trusted.request(environmentId, "/api/inbox", {})).status).toBe(200);
        } finally {
          trusted.dispose();
        }

        const title = "Isolated follow-up delivery";
        const html = "<!doctype html><p>Changes are recorded in sequence.</p>";
        const sourceNote = "Based on the fixture repository.";
        const initialPage = join(temp, "original.html");
        const changedPage = join(temp, "revision.html");
        writeFileSync(initialPage, html);
        writeFileSync(changedPage, "<!doctype html><p>Resume at the last confirmed cursor.</p>");

        const codexChat = crypto.randomUUID();
        const session = crypto.randomUUID();
        const transcript = join(temp, "synthetic-rollout.jsonl");
        writeFileSync(
          transcript,
          JSON.stringify({
            type: "session_meta",
            payload: { id: session, cwd: repo, cli_version: "0.175.0" },
          }) + "\n",
        );
        mkdirSync(join(stateDir, "codex-chat"), { recursive: true });
        writeFileSync(
          join(stateDir, "codex-chat", codexChat + ".json"),
          JSON.stringify({
            session_id: session,
            transcript_path: transcript,
          }),
        );

        // This process implements the provider's OSC metadata locally. It never reads credentials
        // or executes the question. All observations use a synthetic sidecar or public APIs.
        const fixtureBin = join(bin, "codex");
        writeFileSync(
          fixtureBin,
          `#!/usr/bin/env python3
import glob, json, os, subprocess, sys, time
from pathlib import Path
proof = Path(${JSON.stringify(temp)})
state = ${JSON.stringify(stateDir)}
expected = ${JSON.stringify(repo)}
assert os.getcwd() == expected
os.write(1, b"\\x1b]7501;state=working:app=codex\\x1b\\\\")
time.sleep(1)
environment = dict(os.environ)
environment["SIGO_STATE_DIR"] = state
environment["SIGO_SERVICE_ORIGIN"] = ${JSON.stringify(service.origin.origin)}
environment.pop("SIGO_TOKEN", None)
sigo = ${JSON.stringify(compiledSigo())}
def command(*args, stdin=None, check=True):
    result = subprocess.run([sigo, "--json", *args], env=environment, input=stdin,
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    with (proof / "fixture-command-status.jsonl").open("a") as log:
        log.write(json.dumps([args[1], result.returncode]) + "\\n")
    if check:
        result.check_returncode()
    return result
if "initial" in sys.argv:
    command("explainer", "publish", ${JSON.stringify(initialPage)}, "--title",
            ${JSON.stringify(title)}, "--source-note", ${JSON.stringify(sourceNote)})
    sys.exit(0)
files = glob.glob(state + "/explainer-follow-ups/*.json")
assert len(files) == 1
bundle = json.loads(Path(files[0]).read_text())
question = bundle["ownerQuestion"]
assert bundle["reference"]["sourceNote"] == ${JSON.stringify(sourceNote)}
assert "recorded" in bundle["reference"]["html"]
events = proof / "fixture-starts.jsonl"
prior = [json.loads(line) for line in events.read_text().splitlines()] if events.exists() else []
with events.open("a") as log:
    log.write(json.dumps(question) + "\\n")
if question.startswith("Exit") and question not in prior:
    sys.exit(0)
if question.startswith("Revise"):
    while not (proof / "allow-answer").exists():
        time.sleep(0.1)
    wrong = command("explainer", "publish", ${JSON.stringify(changedPage)}, "--title",
                    ${JSON.stringify(title)}, "--source-note", ${JSON.stringify(sourceNote)},
                    "--id", "11111111-1111-4111-8111-111111111111", check=False)
    assert wrong.returncode != 0
    for _ in range(2):
        command("explainer", "publish", ${JSON.stringify(changedPage)}, "--title",
                ${JSON.stringify(title)}, "--source-note", ${JSON.stringify(sourceNote)})
command("explainer", "answer", "--stdin", stdin=b"Only this explicit fixture answer leaves the Computer.")
`,
          { mode: 0o700 },
        );

        const launch = await coreRpc(destinationSocket, "terminal.run", {
          argv: [fixtureBin, "initial"],
          cwd: repo,
          no_parent: true,
          labels: { "sigo.codex-chat": codexChat },
        });
        expect(launch?.error).toBeUndefined();
        const localOrigin = await fixture.destinationOrigin();
        const cookie = await redeemProtoLocalOwnerCookie(stateDir, localOrigin);
        const owner = await connectProtoLoopbackDaemon(localOrigin, cookie);
        try {
          const methods = ExplainerPublicationService.method;
          let pending = "";
          await expect
            .poll(
              async () => {
                pending =
                  (await owner.rpc.unary(methods.getPublicationConsent, {})).pending?.id ?? "";
                return pending;
              },
              { timeout: 20_000 },
            )
            .not.toBe("");
          await owner.rpc.unary(methods.decidePublicationConsent, {
            id: pending,
            choice: DecidePublicationConsentRequest_Choice.KEEP_ON_SIGO,
          });
        } finally {
          owner.close();
        }

        const base = "/v1/explainers";
        const auth = { Authorization: `Bearer ${account.sessionToken}` };
        const summaries = z.object({
          items: z.array(z.object({ id: z.uuid(), version: z.number() })),
        });
        const getSummaries = async () =>
          summaries.parse(await (await service.fetch(base, { headers: auth })).json()).items;
        await expect.poll(async () => (await getSummaries()).length, { timeout: 25_000 }).toBe(1);
        const first = (await getSummaries())[0]!;
        const list = `${base}/${first.id}/follow-ups`;
        const read = async () =>
          followUpListSchema.parse(await (await service.fetch(list, { headers: auth })).json())
            .items;

        async function send(followUpId: string, question: string, revision: number) {
          const intent: FollowUpIntent = {
            id: first.id,
            followUpId,
            version: 1,
            environmentId,
            revision,
            htmlDigest: await followUpHash(html),
            sourceNoteDigest: await followUpHash(sourceNote),
            anchor: {
              kind: "text",
              path: "/p[1]",
              start: 12,
              end: 20,
              quote: "recorded",
              prefix: "Changes are ",
              suffix: " in sequence.",
              uniqueAtCapture: true,
            },
            question,
          };
          const bytes = await device.sign(followUpSigningBytes(account.accountId, intent));
          return service.fetch(revision === 1 ? list : `${list}/${followUpId}/retarget`, {
            method: "POST",
            headers: { ...auth, "Content-Type": "application/json" },
            body: JSON.stringify({
              ...intent,
              publicKey: device.key,
              signature: normalizeFollowUpSignature(new Uint8Array(bytes).buffer),
            }),
          });
        }

        const revise = crypto.randomUUID();
        await fixture.stopDestination();
        expect((await send(revise, "Revise the explanation.", 1)).status).toBe(201);
        expect((await read()).find(({ followUpId }) => followUpId === revise)?.status).toBe(
          "waiting",
        );
        await restartHost();
        const result = () =>
          read().then((items) => items.find(({ followUpId }) => followUpId === revise));
        await expect
          .poll(result, { timeout: 25_000 })
          .toMatchObject({ status: "active", terminal: { address: expect.any(String) } });
        const withdraw = await service.fetch(`${list}/${revise}/withdraw`, {
          method: "POST",
          headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({ revision: 1 }),
        });
        expect(withdraw.status).toBe(409);
        await restartHost();
        writeFileSync(join(temp, "allow-answer"), "");
        await expect.poll(result, { timeout: 30_000 }).toMatchObject({
          status: "answered",
          responder: "new-agent",
          publishedVersion: 2,
          answer: "Only this explicit fixture answer leaves the Computer.",
        });
        expect((await getSummaries()).map(({ version }) => version)).toEqual([2]);

        const retry = crypto.randomUUID();
        expect((await send(retry, "Exit on the first attempt.", 1)).status).toBe(201);
        const retried = () =>
          read().then((items) => items.find(({ followUpId }) => followUpId === retry));
        await expect
          .poll(retried, { timeout: 25_000 })
          .toMatchObject({ status: "failed", failure: "agent-exited" });
        expect(
          readdirSync(join(stateDir, "explainer-follow-ups")).filter((name) =>
            name.endsWith(".json"),
          ),
        ).toEqual([]);
        expect((await send(retry, "Exit on the first attempt.", 2)).status).toBe(200);
        await expect.poll(retried, { timeout: 25_000 }).toMatchObject({
          status: "answered",
          revision: 2,
          responder: "new-agent",
        });
        const rounds = readFileSync(join(temp, "fixture-starts.jsonl"), "utf8").trim().split("\n");
        expect(rounds.map((line) => JSON.parse(line))).toEqual([
          "Revise the explanation.",
          "Exit on the first attempt.",
          "Exit on the first attempt.",
        ]);
        expect((await getSummaries()).map(({ version }) => version)).toEqual([2]);

        const revoked = fixture.run(
          to,
          "device",
          "revoke",
          createHash("sha256")
            .update(
              createPublicKey({ key: device.key, format: "jwk" }).export({
                type: "spki",
                format: "der",
              }),
            )
            .digest("hex"),
          "--yes",
        );
        expect(revoked.code).toBe(0);
        const denied = crypto.randomUUID();
        expect((await send(denied, "A revoked device signed this question.", 1)).status).toBe(201);
        await expect
          .poll(
            () => read().then((items) => items.find(({ followUpId }) => followUpId === denied)),
            { timeout: 25_000 },
          )
          .toMatchObject({ status: "failed", failure: "untrusted-device" });
        expect(readFileSync(join(temp, "fixture-starts.jsonl"), "utf8").trim().split("\n")).toEqual(
          rounds,
        );
      } catch (error) {
        const statusFile = join(temp, "fixture-command-status.jsonl");
        if (existsSync(statusFile)) {
          await test.info().attach("surrogate-command-exit-codes", {
            body: readFileSync(statusFile),
            contentType: "text/plain",
          });
        }
        throw error;
      }
    },
    { bindings: { SIGO_EXPLAINERS_ENABLED: "true" }, destinationRequiresApproval: false },
  );
});
