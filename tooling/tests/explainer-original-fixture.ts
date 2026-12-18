import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, type Page } from "@playwright/test";

import {
  followUpHash,
  followUpSigningBytes,
  normalizeFollowUpSignature,
  type FollowUpIntent,
  type FollowUpResponder,
} from "../../contexts/explainers/src/contract.ts";
import {
  DecidePublicationConsentRequest_Choice,
  ExplainerPublicationService,
} from "../../packages/daemon-protocol/src/index.ts";
import type { TestDevice } from "./environment-client.ts";
import { compiledSigo } from "./host-daemon-fixture.ts";
import { connectProtoLoopbackDaemon, redeemProtoLocalOwnerCookie } from "./proto-backend/index.ts";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const EVIDENCE_DIR = join(REPO_ROOT, ".scratch", "ticket", "SIGO-921");

export const PAGE_HTML =
  "<!doctype html><main><h1>Cursor delivery</h1><p>Changes are <strong>recorded</strong> in sequence.</p></main>";
export const SOURCE_NOTE = "Based on the isolated real-core fixture repository.";
export const TEXT_ANCHOR = {
  kind: "text" as const,
  path: "/main[1]/p[1]",
  start: 12,
  end: 20,
  quote: "recorded",
  prefix: "Changes are ",
  suffix: " in sequence.",
  uniqueAtCapture: true,
};

export function initFixtureRepo(repo: string, env: NodeJS.ProcessEnv) {
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env, encoding: "utf8" });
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
}

export async function approvePublicationConsent(stateDir: string, localOrigin: string) {
  const cookie = await redeemProtoLocalOwnerCookie(stateDir, localOrigin);
  const owner = await connectProtoLoopbackDaemon(localOrigin, cookie);
  try {
    const methods = ExplainerPublicationService.method;
    let pending = "";
    await expect
      .poll(
        async () => {
          pending = (await owner.rpc.unary(methods.getPublicationConsent, {})).pending?.id ?? "";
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
}

export async function saveThemedShots(page: Page, baseName: string) {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  for (const theme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: theme });
    await page.waitForTimeout(150);
    const outPath = join(EVIDENCE_DIR, `${baseName}-${theme}.png`);
    mkdirSync(dirname(outPath), { recursive: true });
    await page.screenshot({ path: outPath });
  }
  await page.emulateMedia({ colorScheme: "light" });
}

export async function signAndSendFollowUp(params: {
  service: { fetch(input: string, init?: RequestInit): Promise<Response> };
  accountId: string;
  sessionToken: string;
  device: TestDevice;
  explainerId: string;
  environmentId: string;
  followUpId: string;
  revision: number;
  question: string;
  mode: "enqueue" | "reply";
  expectedResponder?: FollowUpResponder;
}) {
  const intent: FollowUpIntent = {
    id: params.explainerId,
    followUpId: params.followUpId,
    version: 1,
    environmentId: params.environmentId,
    revision: params.revision,
    htmlDigest: await followUpHash(PAGE_HTML),
    sourceNoteDigest: await followUpHash(SOURCE_NOTE),
    anchor: TEXT_ANCHOR,
    question: params.question,
  };
  const bytes = await params.device.sign(followUpSigningBytes(params.accountId, intent));
  const list = `/v1/explainers/${params.explainerId}/follow-ups`;
  const path = params.mode === "reply" ? `${list}/${params.followUpId}/reply` : list;
  return params.service.fetch(path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${params.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      ...intent,
      ...(params.expectedResponder && { expectedResponder: params.expectedResponder }),
      publicKey: params.device.key,
      signature: normalizeFollowUpSignature(new Uint8Array(bytes).buffer),
    }),
  });
}

export function writeClaudeFixture(params: {
  binPath: string;
  temp: string;
  stateDir: string;
  claudeHome: string;
  repo: string;
  serviceOrigin: string;
  initialPage: string;
  session1: string;
  session2: string;
}) {
  writeFileSync(
    params.binPath,
    `#!/usr/bin/env python3
import glob, json, os, re, subprocess, sys, threading, time
from pathlib import Path

temp = Path(${JSON.stringify(params.temp)})
state = ${JSON.stringify(params.stateDir)}
claude_home = Path(${JSON.stringify(params.claudeHome)})
repo = ${JSON.stringify(params.repo)}
sigo = ${JSON.stringify(compiledSigo())}
env = dict(os.environ)
env["SIGO_STATE_DIR"] = state
env["SIGO_SERVICE_ORIGIN"] = ${JSON.stringify(params.serviceOrigin)}
env["SIGO_CLAUDE_HOME"] = str(claude_home)
env.pop("SIGO_TOKEN", None)

def osc(st):
    os.write(1, f"\\x1b]7501;state={st}:app=claude-code\\x1b\\\\".encode())

def run_sigo(*args, stdin=None):
    subprocess.run([sigo, "--json", *args], env=env, input=stdin, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

if "interactive" not in sys.argv:
    assert os.getcwd() == repo
    osc("working")
    time.sleep(0.4)
    files = glob.glob(state + "/explainer-follow-ups/*.json")
    assert len(files) >= 1
    bundle = json.loads(Path(sorted(files)[-1]).read_text())
    with (temp / "claude-new-agent-starts.jsonl").open("a") as log:
        log.write(json.dumps(bundle["ownerQuestion"]) + "\\n")
    run_sigo("explainer", "answer", "--stdin",
             stdin=b"Fallback new Claude agent answered after session switch.")
    osc("done")
    sys.exit(0)

def write_session(sid):
    transcript = claude_home / "projects" / "demo" / f"{sid}.jsonl"
    transcript.write_text(json.dumps({"type": "user", "message": {"role": "user", "content": "init"}}) + "\\n")
    (claude_home / "sessions" / f"{os.getpid()}.json").write_text(
        json.dumps({"pid": os.getpid(), "sessionId": sid, "cwd": repo, "version": "2.1.12"})
    )

write_session(${JSON.stringify(params.session1)})
osc("working")
time.sleep(0.5)
run_sigo("explainer", "publish", ${JSON.stringify(params.initialPage)},
         "--title", "Cursor delivery", "--source-note", ${JSON.stringify(SOURCE_NOTE)})
osc("done")
os.write(1, "\\r\\n\\u276f ".encode("utf-8"))
(temp / "claude-ready").write_text(str(os.getpid()))

def control_loop():
    while True:
        for name, action in [
            ("set-working", lambda: osc("working")),
            ("set-done", lambda: osc("done")),
            ("switch-session", lambda: write_session(${JSON.stringify(params.session2)})),
        ]:
            flag = temp / name
            if flag.exists():
                flag.unlink(missing_ok=True)
                action()
                (temp / f"{name}.ack").write_text("ok")
        time.sleep(0.05)

threading.Thread(target=control_loop, daemon=True).start()

for raw in sys.stdin:
    line = raw.rstrip("\\r\\n")
    with (temp / "claude-original-received.jsonl").open("a") as log:
        log.write(json.dumps(line) + "\\n")
    match = re.search(r"(/[^\\s]+/explainer-follow-ups/[0-9a-f-]+\\.json)", line)
    if match:
        osc("working")
        bundle = json.loads(Path(match.group(1)).read_text())
        q = bundle["ownerQuestion"]
        if "cursor guarantee" in q:
            run_sigo("explainer", "answer", "--needs-you",
                     "--choice", "Add a short section",
                     "--choice", "Just a sentence",
                     "--stdin",
                     stdin=b"Should I expand the page or answer in one sentence?")
        else:
            run_sigo("explainer", "answer", "--stdin",
                     stdin=b"Original Claude added the exact cursor guarantee.")
        osc("done")
    os.write(1, "\\r\\n\\u276f ".encode("utf-8"))
`,
    { mode: 0o700 },
  );
}

export function writeCodexFixture(params: {
  binPath: string;
  temp: string;
  stateDir: string;
  repo: string;
  serviceOrigin: string;
  initialPage: string;
  rolloutPath: string;
}) {
  writeFileSync(
    params.binPath,
    `#!/usr/bin/env python3
import glob, json, os, re, subprocess, sys, threading, time
from pathlib import Path

temp = Path(${JSON.stringify(params.temp)})
state = ${JSON.stringify(params.stateDir)}
repo = ${JSON.stringify(params.repo)}
sigo = ${JSON.stringify(compiledSigo())}
env = dict(os.environ)
env["SIGO_STATE_DIR"] = state
env["SIGO_SERVICE_ORIGIN"] = ${JSON.stringify(params.serviceOrigin)}
env.pop("SIGO_TOKEN", None)

def osc(st):
    os.write(1, f"\\x1b]7501;state={st}:app=codex\\x1b\\\\".encode())

def run_sigo(*args, stdin=None):
    subprocess.run([sigo, "--json", *args], env=env, input=stdin, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

if "interactive" not in sys.argv:
    assert os.getcwd() == repo
    osc("working")
    time.sleep(0.4)
    files = glob.glob(state + "/explainer-follow-ups/*.json")
    assert len(files) >= 1
    bundle = json.loads(Path(sorted(files)[-1]).read_text())
    with (temp / "codex-new-agent-starts.jsonl").open("a") as log:
        log.write(json.dumps(bundle["ownerQuestion"]) + "\\n")
    run_sigo("explainer", "answer", "--stdin",
             stdin=b"Fallback new Codex agent answered after terminal exit.")
    osc("done")
    sys.exit(0)

rollout_fd = open(${JSON.stringify(params.rolloutPath)}, "rb")
osc("working")
time.sleep(0.5)
run_sigo("explainer", "publish", ${JSON.stringify(params.initialPage)},
         "--title", "Cursor delivery", "--source-note", ${JSON.stringify(SOURCE_NOTE)})
osc("done")
os.write(1, "\\r\\n\\u203a ".encode("utf-8"))
(temp / "codex-ready").write_text("1")

def control_loop():
    while True:
        for name, action in [
            ("set-working", lambda: osc("working")),
            ("set-done", lambda: osc("done")),
            ("exit-codex", lambda: os._exit(0)),
        ]:
            flag = temp / name
            if flag.exists():
                flag.unlink(missing_ok=True)
                (temp / f"{name}.ack").write_text("ok")
                action()
        time.sleep(0.05)

threading.Thread(target=control_loop, daemon=True).start()

for raw in sys.stdin:
    line = raw.rstrip("\\r\\n")
    with (temp / "codex-original-received.jsonl").open("a") as log:
        log.write(json.dumps(line) + "\\n")
    match = re.search(r"(/[^\\s]+/explainer-follow-ups/[0-9a-f-]+\\.json)", line)
    if match:
        osc("working")
        bundle = json.loads(Path(match.group(1)).read_text())
        q = bundle["ownerQuestion"]
        if "Clarify first" in q:
            run_sigo("explainer", "answer", "--clarify", "--stdin",
                     stdin=b"Which commit range should Codex verify?")
        elif "Only HEAD" in q:
            run_sigo("explainer", "answer", "--stdin",
                     stdin=b"Original Codex verified HEAD cleanly.")
        else:
            run_sigo("explainer", "answer", "--stdin",
                     stdin=b"Original Codex answered directly.")
        osc("done")
    os.write(1, "\\r\\n\\u203a ".encode("utf-8"))
`,
    { mode: 0o700 },
  );
}
