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
  explainerVersionSchema,
  followUpAuthorizationBytes,
  followUpAuthorizationResponseSchema,
  followUpHash,
  followUpListSchema,
  followUpSigningBytes,
  normalizeFollowUpSignature,
  type FollowUpIntent,
  type FollowUpLaunch,
} from "../../contexts/explainers/src/contract.ts";
import { getProtoInbox } from "../../contexts/terminals/src/client.ts";
import {
  DecidePublicationConsentRequest_Choice,
  ExplainerPublicationService,
  isDaemonRpcError,
  SourceComparisonService,
  StatusCode,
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
          await getProtoInbox(trusted.rpc);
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

test("a different Computer authorizes and delivers a retargeted v2 follow-up using local repository identity", async () => {
  const fixtureHost = process.env.SIGO_TEST_DELIVERY_HOST;
  test.skip(
    !process.env.SIGO_TEST_HC || !fixtureHost,
    "Requires an isolated real herdr-core and the Rust explainer_delivery_fixture example.",
  );
  test.setTimeout(210_000);
  await withComputers(
    async (fixture) => {
      const {
        service,
        account,
        from,
        to,
        id: destinationId,
        sourceSocket,
        destinationSocket,
      } = fixture;
      const sourceStateDir = String(from.SIGO_STATE_DIR);
      const destStateDir = String(to.SIGO_STATE_DIR);
      const sourceTemp = realpathSync(String(from.HOME));
      const destTemp = realpathSync(String(to.HOME));
      const sourceRepo = join(sourceTemp, "source-repo");
      const destRepo = join(destTemp, "destination-repo");
      const sourceBin = join(sourceTemp, "source-bin");
      const destBin = join(destTemp, "dest-bin");
      mkdirSync(sourceRepo);
      mkdirSync(sourceBin);
      mkdirSync(destBin);

      const remoteUrl = "https://git.example.test/sigo/retarget-fixture.git";
      const gitIn = (cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) =>
        execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
      gitIn(sourceRepo, from, "init", "-q");
      gitIn(sourceRepo, from, "remote", "add", "origin", remoteUrl);
      gitIn(
        sourceRepo,
        from,
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=fixture@example.test",
        "commit",
        "--allow-empty",
        "-qm",
        "Initial retarget fixture",
      );
      const commit = gitIn(sourceRepo, from, "rev-parse", "HEAD");
      execFileSync("git", ["clone", "-q", sourceRepo, destRepo], { env: to, encoding: "utf8" });
      gitIn(destRepo, to, "remote", "set-url", "origin", remoteUrl);
      expect(gitIn(destRepo, to, "rev-parse", "HEAD")).toBe(commit);

      const token = fixture.clientEnv(to).SIGO_TOKEN;
      if (!token) throw new Error("Fixture Account token missing");
      const credentialInput =
        JSON.stringify({
          service: service.origin.origin,
          account: account.accountId,
          bearer: token,
        }) + "\n";

      const sourceHost = { ...from, PATH: `${sourceBin}:${from.PATH}` };
      const destHost = { ...to, PATH: `${destBin}:${to.PATH}` };
      await fixture.restartSource(sourceHost, fixtureHost, credentialInput);
      await fixture.restartDestination(destHost, fixtureHost, credentialInput);

      const title = "Cross-computer retarget";
      const html = "<!doctype html><p>Changes are recorded across computers.</p>";
      const sourceNote = "Based on the shared fixture repository.";
      const initialPage = join(sourceTemp, "original.html");
      writeFileSync(initialPage, html);

      const codexChat = crypto.randomUUID();
      const session = crypto.randomUUID();
      const transcript = join(sourceTemp, "synthetic-rollout.jsonl");
      writeFileSync(
        transcript,
        JSON.stringify({
          type: "session_meta",
          payload: { id: session, cwd: sourceRepo, cli_version: "0.175.0" },
        }) + "\n",
      );
      mkdirSync(join(sourceStateDir, "codex-chat"), { recursive: true });
      writeFileSync(
        join(sourceStateDir, "codex-chat", `${codexChat}.json`),
        JSON.stringify({ session_id: session, transcript_path: transcript }),
      );

      const sourceCodex = join(sourceBin, "codex");
      writeFileSync(
        sourceCodex,
        `#!/usr/bin/env python3
import os, subprocess, sys, time
os.write(1, b"\\x1b]7501;state=working:app=codex\\x1b\\\\")
time.sleep(1)
env = dict(os.environ)
env["SIGO_STATE_DIR"] = ${JSON.stringify(sourceStateDir)}
env["SIGO_SERVICE_ORIGIN"] = ${JSON.stringify(service.origin.origin)}
env.pop("SIGO_TOKEN", None)
subprocess.run([
    ${JSON.stringify(compiledSigo())}, "--json", "explainer", "publish",
    ${JSON.stringify(initialPage)}, "--title", ${JSON.stringify(title)},
    "--source-note", ${JSON.stringify(sourceNote)},
], env=env, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
`,
        { mode: 0o700 },
      );

      const destCodex = join(destBin, "codex");
      writeFileSync(
        destCodex,
        `#!/usr/bin/env python3
import glob, json, os, subprocess, time
from pathlib import Path
assert os.getcwd() == ${JSON.stringify(destRepo)}
os.write(1, b"\\x1b]7501;state=working:app=codex\\x1b\\\\")
time.sleep(1)
state = ${JSON.stringify(destStateDir)}
files = glob.glob(state + "/explainer-follow-ups/*.json")
assert len(files) == 1
bundle = json.loads(Path(files[0]).read_text())
assert bundle["reference"]["repository"] == ${JSON.stringify(destRepo)}
assert bundle["reference"]["commit"] == ${JSON.stringify(commit)}
with (Path(${JSON.stringify(destTemp)}) / "dest-starts.jsonl").open("a") as log:
    log.write(json.dumps(bundle["ownerQuestion"]) + "\\n")
env = dict(os.environ)
env["SIGO_STATE_DIR"] = state
env["SIGO_SERVICE_ORIGIN"] = ${JSON.stringify(service.origin.origin)}
env.pop("SIGO_TOKEN", None)
subprocess.run([
    ${JSON.stringify(compiledSigo())}, "--json", "explainer", "answer", "--stdin",
], env=env, input=b"Answered from destination Computer.", check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
`,
        { mode: 0o700 },
      );

      // Keep one live terminal open in destination-repo so Computer B discovers its local checkout.
      const keepAlive = await coreRpc(destinationSocket, "terminal.run", {
        argv: ["/bin/sleep", "120"],
        cwd: destRepo,
        no_parent: true,
      });
      expect(keepAlive?.error).toBeUndefined();

      const launch = await coreRpc(sourceSocket, "terminal.run", {
        argv: [sourceCodex],
        cwd: sourceRepo,
        no_parent: true,
        labels: { "sigo.codex-chat": codexChat },
      });
      expect(launch?.error).toBeUndefined();

      const sourceDaemonOrigin = await fixture.sourceDaemonOrigin();
      const sourceCookie = await redeemProtoLocalOwnerCookie(sourceStateDir, sourceDaemonOrigin);
      const sourceOwner = await connectProtoLoopbackDaemon(sourceDaemonOrigin, sourceCookie);
      try {
        const methods = ExplainerPublicationService.method;
        let pending = "";
        await expect
          .poll(
            async () => {
              pending =
                (await sourceOwner.rpc.unary(methods.getPublicationConsent, {})).pending?.id ?? "";
              return pending;
            },
            { timeout: 20_000 },
          )
          .not.toBe("");
        await sourceOwner.rpc.unary(methods.decidePublicationConsent, {
          id: pending,
          choice: DecidePublicationConsentRequest_Choice.KEEP_ON_SIGO,
        });
      } finally {
        sourceOwner.close();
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
      const versionBody = explainerVersionSchema.parse(
        await (await service.fetch(`${base}/${first.id}/versions/1`, { headers: auth })).json(),
      );
      const repositoryIdentity = versionBody.origin?.repository?.identity;
      expect(repositoryIdentity).toMatch(/^[a-f0-9]{64}$/);
      expect(versionBody.origin?.repository?.commit).toBe(commit);
      expect(versionBody.origin?.conversation?.agent).toBe("codex");
      expect(versionBody.origin?.environmentId).not.toBe(destinationId);

      const device = await createDevice();
      const revokedDevice = await createDevice();
      const trusted = await fixtureSecureChannel(service, account, destinationId, device, true);
      const revokedChannel = await fixtureSecureChannel(
        service,
        account,
        destinationId,
        revokedDevice,
        true,
      );
      await getProtoInbox(trusted.rpc);
      await getProtoInbox(revokedChannel.rpc);

      const list = `${base}/${first.id}/follow-ups`;
      const read = async () =>
        followUpListSchema.parse(await (await service.fetch(list, { headers: auth })).json()).items;
      const htmlDigest = await followUpHash(html);
      const sourceNoteDigest = await followUpHash(sourceNote);
      const anchor = {
        kind: "text" as const,
        path: "/p[1]",
        start: 12,
        end: 20,
        quote: "recorded",
        prefix: "Changes are ",
        suffix: " across computers.",
        uniqueAtCapture: true,
      };

      async function sendFollowUp(
        signer: typeof device,
        intent: FollowUpIntent,
        launchPayload?: FollowUpLaunch,
      ) {
        const input = { ...intent, ...(launchPayload && { launch: launchPayload }) };
        const bytes = await signer.sign(followUpSigningBytes(account.accountId, input));
        return service.fetch(
          intent.revision === 1 ? list : `${list}/${intent.followUpId}/retarget`,
          {
            method: "POST",
            headers: { ...auth, "Content-Type": "application/json" },
            body: JSON.stringify({
              ...input,
              publicKey: signer.key,
              signature: normalizeFollowUpSignature(new Uint8Array(bytes).buffer),
            }),
          },
        );
      }

      try {
        // 1. Negative v1 check: Computer B has no local publication provenance, so v1 fails cleanly.
        const followUpId = crypto.randomUUID();
        const v1Intent: FollowUpIntent = {
          id: first.id,
          followUpId,
          version: 1,
          environmentId: destinationId,
          revision: 1,
          htmlDigest,
          sourceNoteDigest,
          anchor,
          question: "Answer from the second Computer.",
        };
        expect((await sendFollowUp(device, v1Intent)).status).toBe(201);
        const current = () =>
          read().then((items) => items.find((item) => item.followUpId === followUpId));
        await expect
          .poll(current, { timeout: 25_000 })
          .toMatchObject({ status: "failed", failure: "repository-unavailable" });

        // 2. Negative AuthorizeFollowUp checks: wrong repository identity, missing commit, invalid agent.
        const v2Intent: FollowUpIntent = { ...v1Intent, revision: 2 };
        const intentDigest = await followUpHash(
          followUpAuthorizationBytes(account.accountId, v2Intent),
        );
        const expectAuthorizeStatus = async (
          input: {
            accountId: string;
            intentDigest: string;
            repositoryIdentity: string;
            commit: string;
            agent: string;
          },
          expected: StatusCode,
        ) => {
          const caught = await trusted.rpc
            .unary(SourceComparisonService.method.authorizeFollowUp, {
              operationId: crypto.randomUUID(),
              ...input,
            })
            .then(
              () => undefined,
              (error: unknown) => error,
            );
          expect(isDaemonRpcError(caught) ? caught.status : caught).toBe(expected);
        };
        await expectAuthorizeStatus(
          {
            accountId: account.accountId,
            intentDigest,
            repositoryIdentity: "0".repeat(64),
            commit,
            agent: "codex",
          },
          StatusCode.NOT_FOUND,
        );
        const repoId = repositoryIdentity!;
        await expectAuthorizeStatus(
          {
            accountId: account.accountId,
            intentDigest,
            repositoryIdentity: repoId,
            commit: "f".repeat(40),
            agent: "codex",
          },
          StatusCode.NOT_FOUND,
        );
        await expectAuthorizeStatus(
          {
            accountId: account.accountId,
            intentDigest,
            repositoryIdentity: repoId,
            commit,
            agent: "bash",
          },
          StatusCode.INVALID_ARGUMENT,
        );

        // 3. Positive AuthorizeFollowUp + daemon restart persistence + v2 retarget delivery.
        const authorized = await trusted.rpc.unary(
          SourceComparisonService.method.authorizeFollowUp,
          {
            operationId: crypto.randomUUID(),
            accountId: account.accountId,
            intentDigest,
            repositoryIdentity: repoId,
            commit,
            agent: "codex",
          },
        );
        const { capability } = followUpAuthorizationResponseSchema.parse({
          capability: authorized.capability,
        });

        // Mint capability for revokedDevice before revoking it and restarting Computer B.
        const revokedFollowUpId = crypto.randomUUID();
        const revokedIntent: FollowUpIntent = {
          ...v1Intent,
          followUpId: revokedFollowUpId,
          revision: 1,
          question: "Revoked after authorization.",
        };
        const revokedDigest = await followUpHash(
          followUpAuthorizationBytes(account.accountId, revokedIntent),
        );
        const revokedAuth = await revokedChannel.rpc.unary(
          SourceComparisonService.method.authorizeFollowUp,
          {
            operationId: crypto.randomUUID(),
            accountId: account.accountId,
            intentDigest: revokedDigest,
            repositoryIdentity: repoId,
            commit,
            agent: "codex",
          },
        );
        const { capability: revokedCapability } = followUpAuthorizationResponseSchema.parse({
          capability: revokedAuth.capability,
        });
        trusted.dispose();
        revokedChannel.dispose();

        // Restart Computer B with SIGO_ALLOW_REMOTE_WRITES=0: it must NOT pull or consume the
        // persisted capability while remote writes are disabled.
        await fixture.restartDestination(
          { ...destHost, SIGO_ALLOW_REMOTE_WRITES: "0" },
          fixtureHost,
          credentialInput,
        );

        const launchPayload: FollowUpLaunch = {
          capability,
          repositoryIdentity: repositoryIdentity!,
          commit,
          agent: "codex",
        };
        const retargeted = await sendFollowUp(device, v2Intent, launchPayload);
        expect(retargeted.status).toBe(200);
        const retargetedBody = await retargeted.json();
        expect(retargetedBody).toMatchObject({
          followUpId,
          revision: 2,
          environmentId: destinationId,
          status: "waiting",
          requiresRetargetAuthorization: true,
        });
        expect(retargetedBody).not.toHaveProperty("launch");

        await new Promise((resolve) => setTimeout(resolve, 2500));
        expect(await current()).toMatchObject({
          followUpId,
          revision: 2,
          status: "waiting",
        });
        expect(existsSync(join(destTemp, "dest-starts.jsonl"))).toBe(false);

        // Restart Computer B with remote writes enabled: the persisted capability survives
        // restarts and delivers the queued retargeted v2 follow-up.
        await fixture.restartDestination(destHost, fixtureHost, credentialInput);

        await expect.poll(current, { timeout: 30_000 }).toMatchObject({
          status: "answered",
          revision: 2,
          environmentId: destinationId,
          responder: "new-agent",
          answer: "Answered from destination Computer.",
        });

        // 4. Forged capability UUID (not minted by Computer B) must fail with invalid-proof.
        const forgedId = crypto.randomUUID();
        const forgedIntent: FollowUpIntent = {
          ...v1Intent,
          followUpId: forgedId,
          revision: 1,
          question: "Forged capability.",
        };
        expect(
          (
            await sendFollowUp(device, forgedIntent, {
              capability: crypto.randomUUID(),
              repositoryIdentity: repositoryIdentity!,
              commit,
              agent: "codex",
            })
          ).status,
        ).toBe(201);
        await expect
          .poll(() => read().then((items) => items.find((item) => item.followUpId === forgedId)), {
            timeout: 25_000,
          })
          .toMatchObject({ status: "failed", failure: "invalid-proof" });

        // 5. Revoking a device after capability minting must still block delivery (current trust).
        const revokedFingerprint = createHash("sha256")
          .update(
            createPublicKey({ key: revokedDevice.key, format: "jwk" }).export({
              type: "spki",
              format: "der",
            }),
          )
          .digest("hex");
        expect(fixture.run(to, "device", "revoke", revokedFingerprint, "--yes").code).toBe(0);
        expect(
          (
            await sendFollowUp(revokedDevice, revokedIntent, {
              capability: revokedCapability,
              repositoryIdentity: repositoryIdentity!,
              commit,
              agent: "codex",
            })
          ).status,
        ).toBe(201);
        await expect
          .poll(
            () =>
              read().then((items) => items.find((item) => item.followUpId === revokedFollowUpId)),
            { timeout: 25_000 },
          )
          .toMatchObject({ status: "failed", failure: "untrusted-device" });

        // Only the single authorized v2 follow-up launched an agent terminal on Computer B.
        const starts = readFileSync(join(destTemp, "dest-starts.jsonl"), "utf8").trim().split("\n");
        expect(starts.map((line) => JSON.parse(line))).toEqual([
          "Answer from the second Computer.",
        ]);
      } finally {
        trusted.dispose();
        revokedChannel.dispose();
      }
    },
    { bindings: { SIGO_EXPLAINERS_ENABLED: "true" }, destinationRequiresApproval: false },
  );
});
