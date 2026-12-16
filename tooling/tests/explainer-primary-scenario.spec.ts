import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { expect, test, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { createTestAccount } from "../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../apps/server/test/fake-github.ts";
import { signInOnWeb } from "../../apps/server/test/web-sign-in.ts";
import { addWorkspaceMember, seedWorkspaces } from "../../apps/server/test/workspaces.ts";
import { createdPersonalAccessTokenSchema } from "../../contexts/accounts/src/contract.ts";
import { signInAs, startAccountWebHost, startLocalService } from "./account-fixture.ts";
import { cleanUp, coreRpc, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { compiledSigo, runHostDaemon, runSigoCapture } from "./host-daemon-fixture.ts";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const EVIDENCE_DIR = join(REPO_ROOT, ".scratch", "ticket", "SIGO-923");
const PUBLIC_ORIGIN = "https://pages.sigo.sh";
const TITLE = "Sync queue architecture";
const SOURCE_NOTE = "Based on src/sync.rs in the isolated primary-scenario repository.";
const PAGE_V1 = `<!doctype html><meta name="color-scheme" content="light dark"><style>body{font:16px system-ui;margin:0;padding:2rem;line-height:1.6}main{max-width:44rem;margin:0 auto}</style><main><h1>${TITLE}</h1><p>Queued writes use an <strong>idempotency</strong> key to avoid duplicate application.</p><p>Transient failures retry with exponential <strong>backoff</strong> after reconnecting.</p><script>document.body.dataset.scriptRan='yes'</script></main>`;
const ANSWER_TEXT =
  "A new agent checked src/sync.rs: retries use idempotency keys and exponential backoff.";

const AXE_SOURCE = readFileSync(
  createRequire(import.meta.url).resolve("axe-core/axe.min.js"),
  "utf8",
);
const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

const ptyStateSchema = z.object({
  pid: z.number().int().positive(),
  grid: z.tuple([z.number().int().positive(), z.number().int().positive()]),
  winches: z.number().int().nonnegative(),
});

const catalogSchema = z.object({
  computers: z.array(z.object({ id: z.string(), online: z.boolean(), local: z.boolean() })),
});

const sessionResponseSchema = z.object({
  user: z.object({
    id: z.string().min(1),
    name: z.string().min(1),
    email: z.string().min(1),
  }),
});

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });

async function saveThemedShots(page: Page, baseName: string) {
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

type AxeViolationSummary = {
  id: string;
  impact: string | null | undefined;
  help: string;
  targets: string[];
};

async function expectNoSeriousAxeViolations(target: Locator, label: string) {
  await expect(target).toBeVisible();
  const page = target.page();
  await page.evaluate(AXE_SOURCE);
  const violations = await target.evaluate(async (element, tags) => {
    const axe = Reflect.get(window, "axe") as typeof import("axe-core");
    const report = await axe.run(element, { runOnly: { type: "tag", values: tags } });
    return report.violations.map(({ id, impact, help, nodes }) => ({
      id,
      impact,
      help,
      targets: nodes.map(({ target: nodeTarget }) => nodeTarget.join(" ")),
    }));
  }, AXE_TAGS);
  const seriousOrCritical = (violations as AxeViolationSummary[]).filter(
    (item) => item.impact === "serious" || item.impact === "critical",
  );
  expect(seriousOrCritical, `Serious/critical WCAG violations in ${label}`).toEqual([]);
}

function initSourceRepo(repo: string, env: NodeJS.ProcessEnv) {
  const remote = `${repo}-origin.git`;
  mkdirSync(remote, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", "-b", "main"], { cwd: remote, env });
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(
    join(repo, "src", "sync.rs"),
    "pub fn enqueue_with_idempotency_key() {}\npub fn backoff_ms(attempt: u32) -> u64 { 100 << attempt.min(6) }\n",
  );
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("remote", "add", "origin", remote);
  git("add", "src/sync.rs");
  git(
    "-c",
    "user.name=Fixture",
    "-c",
    "user.email=fixture@example.test",
    "commit",
    "-qm",
    "Initial sync queue source",
  );
  git("push", "-q", "-u", "origin", "main");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
}

function writeCodexFixture(params: {
  binPath: string;
  root: string;
  stateDir: string;
  serviceOrigin: string;
  pageV1: string;
  releasePublish: string;
  exitPublisher: string;
  publishStatus: string;
  ptyState: string;
}) {
  writeFileSync(
    params.binPath,
    `#!/usr/bin/env python3
import fcntl, glob, json, os, re, signal, struct, subprocess, sys, termios, time, tty
from pathlib import Path

state = ${JSON.stringify(params.stateDir)}
sigo = ${JSON.stringify(compiledSigo())}
env = dict(os.environ)
env["SIGO_STATE_DIR"] = state
env["SIGO_SERVICE_ORIGIN"] = ${JSON.stringify(params.serviceOrigin)}
env.pop("SIGO_TOKEN", None)

def osc(st):
    os.write(1, f"\\x1b]7501;state={st}:app=codex\\x1b\\\\".encode())

if "publish" in sys.argv:
    winches = 0
    pty_file = Path(${JSON.stringify(params.ptyState)})
    def record_pty(*_args):
        global winches
        if _args:
            winches += 1
        rows, cols, _, _ = struct.unpack("HHHH", fcntl.ioctl(0, termios.TIOCGWINSZ, b"\\x00" * 8))
        tmp = pty_file.with_suffix(".tmp")
        tmp.write_text(json.dumps({"pid": os.getpid(), "grid": [cols, rows], "winches": winches}))
        tmp.replace(pty_file)
    signal.signal(signal.SIGWINCH, record_pty)
    tty.setraw(sys.stdin.fileno())
    osc("working")
    os.write(1, b"Ready to publish\\r\\n")
    record_pty()
    while not Path(${JSON.stringify(params.releasePublish)}).exists():
        time.sleep(0.05)
    record_pty()
    result = subprocess.run(
        [sigo, "--json", "explainer", "publish", ${JSON.stringify(params.pageV1)},
         "--title", ${JSON.stringify(TITLE)},
         "--source-note", ${JSON.stringify(SOURCE_NOTE)},
         "--source-file", "src/sync.rs"],
        env=env,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    Path(${JSON.stringify(params.publishStatus)}).write_text(str(result.returncode))
    while not Path(${JSON.stringify(params.exitPublisher)}).exists():
        time.sleep(0.05)
    sys.exit(0)

osc("working")
time.sleep(0.25)
arg_text = " ".join(sys.argv[1:])
match = re.search(r"(/[^\\s]+/explainer-follow-ups/[0-9a-f-]+\\.json)", arg_text)
if match:
    bundle_path = match.group(1)
else:
    files = sorted(glob.glob(state + "/explainer-follow-ups/*.json"))
    assert len(files) >= 1, "Expected a delivered follow-up bundle"
    bundle_path = files[-1]
bundle = json.loads(Path(bundle_path).read_text())
assert "duplicate submissions" in bundle["ownerQuestion"]
subprocess.run(
    [sigo, "--json", "explainer", "answer", "--stdin"],
    env=env,
    input=${JSON.stringify(ANSWER_TEXT)}.encode("utf-8"),
    check=True,
    stdout=subprocess.DEVNULL,
    stderr=subprocess.DEVNULL,
)
`,
    { mode: 0o700 },
  );
}

test("completes the primary Explainer scenario end to end with default-on flag and zero serious WCAG violations", async ({
  page,
  browser,
}) => {
  const fixtureHost = process.env.SIGO_TEST_DELIVERY_HOST;
  test.skip(
    !process.env.SIGO_TEST_HC || !fixtureHost,
    "Requires an isolated real herdr-core and the Rust explainer_delivery_fixture example.",
  );
  test.setTimeout(240_000);

  const root = mkdtempSync("/tmp/sigo-remote-");
  const web = startAccountWebHost();
  const memberContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  const outsideContext = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let service: Awaited<ReturnType<typeof startLocalService>>["service"] | undefined;
  try {
    const webOrigin = await web.ready;
    const github = fakeGitHub();
    // Intentionally omit SIGO_EXPLAINERS_ENABLED to prove Explainers are enabled by default.
    ({ service } = await startLocalService({
      webOrigin,
      github,
      bindings: {
        SIGO_PUBLIC_EXPLAINERS_ENABLED: "true",
        SIGO_PUBLIC_EXPLAINERS_ORIGIN: PUBLIC_ORIGIN,
      },
    }));

    const ownerBearer = await signInOnWeb(service, github);
    const sessionReply = await service.fetch("/api/auth/get-session", {
      headers: { Authorization: `Bearer ${ownerBearer}` },
    });
    expect(sessionReply.status).toBe(200);
    const { user: owner } = sessionResponseSchema.parse(await sessionReply.json());

    const patReply = await service.fetch("/api/auth/personal-access-token/create", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${ownerBearer}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ name: "Primary scenario link", expiresInDays: 7 }),
    });
    expect(patReply.status).toBe(200);
    const { token: pat } = createdPersonalAccessTokenSchema.parse(await patReply.json());

    const d1 = await service.d1();
    const workspaceId = crypto.randomUUID();
    const member = await createTestAccount(d1, { name: "Mei Chen" });
    await seedWorkspaces(
      d1,
      { accountId: owner.id, name: owner.name, email: owner.email, sessionToken: ownerBearer },
      [{ id: workspaceId, name: "Payments", key: "PAY" }],
    );
    await addWorkspaceMember(d1, workspaceId, member, { role: "member" });

    const home = join(root, "home");
    const stateDir = join(home, "state");
    const repo = join(home, "repo");
    const bin = join(home, "bin");
    mkdirSync(home, { mode: 0o700, recursive: true });
    mkdirSync(bin, { recursive: true });

    core = await startCore(join(root, "core"), "explainer-primary");
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HOME: home,
      HC_SOCKET: core.socketPath,
      SIGO_CORE_SOCKETS: "[]",
      SIGO_STATE_DIR: stateDir,
      SIGO_SERVICE_ORIGIN: service.origin.origin,
      SIGO_PORT: "0",
      ...(process.env.SSL_CERT_FILE && { SSL_CERT_FILE: process.env.SSL_CERT_FILE }),
    };
    initSourceRepo(repo, baseEnv);

    const linked = runSigoCapture({ ...baseEnv, SIGO_TOKEN: pat }, ["computer", "link", "--json"]);
    expect(linked.code, linked.output).toBe(0);

    const credentialInput =
      JSON.stringify({
        service: service.origin.origin,
        account: owner.id,
        bearer: pat,
      }) + "\n";
    daemon = runHostDaemon(
      {
        ...baseEnv,
        SIGO_WEB_ASSETS: join(REPO_ROOT, "apps", "web", "dist"),
      },
      20_000,
      false,
      fixtureHost,
      credentialInput,
    );
    await daemon.origin;

    let environmentId = "";
    await expect
      .poll(
        () => {
          const listed = runSigoCapture({ ...baseEnv, SIGO_TOKEN: pat }, [
            "--json",
            "computer",
            "list",
          ]);
          if (listed.code !== 0) return false;
          const local = catalogSchema
            .parse(JSON.parse(listed.stdout))
            .computers.find((c) => c.local);
          environmentId = local?.id ?? "";
          return local?.online ?? false;
        },
        { timeout: 20_000 },
      )
      .toBe(true);

    const pageV1 = join(home, "sync-queue.html");
    const releasePublish = join(home, "release-publish");
    const exitPublisher = join(home, "exit-publisher");
    const publishStatus = join(home, "publish-status");
    const ptyState = join(home, "pty-state.json");
    const codexBin = join(bin, "codex");
    writeFileSync(pageV1, PAGE_V1);
    writeCodexFixture({
      binPath: codexBin,
      root,
      stateDir,
      serviceOrigin: service.origin.origin,
      pageV1,
      releasePublish,
      exitPublisher,
      publishStatus,
      ptyState,
    });

    const codexChat = crypto.randomUUID();
    const codexSession = crypto.randomUUID();
    const codexTranscript = join(home, "synthetic-rollout.jsonl");
    writeFileSync(
      codexTranscript,
      JSON.stringify({
        type: "session_meta",
        payload: { id: codexSession, cwd: repo, cli_version: "0.175.0" },
      }) + "\n",
    );
    mkdirSync(join(stateDir, "codex-chat"), { recursive: true });
    writeFileSync(
      join(stateDir, "codex-chat", `${codexChat}.json`),
      JSON.stringify({
        session_id: codexSession,
        transcript_path: codexTranscript,
      }),
    );

    const launched = await coreRpc(core.socketPath, "terminal.run", {
      argv: [codexBin, "publish"],
      cwd: repo,
      no_parent: true,
      labels: { "sigo.codex-chat": codexChat },
    });
    expect(launched?.error).toBeUndefined();
    const { address } = z.object({ address: z.string() }).parse(launched.result);
    await seedSinglePaneSpace(core.socketPath, address);

    const readPtyState = () => ptyStateSchema.parse(JSON.parse(readFileSync(ptyState, "utf8")));
    await expect.poll(() => existsSync(ptyState), { timeout: 15_000 }).toBe(true);

    // Open Owner Workbench on the linked Computer via Relay (auto-enrolls Trusted Device).
    await signInAs(page, service, ownerBearer);
    const workbenchUrl = new URL(`/computers/${environmentId}`, webOrigin);
    workbenchUrl.searchParams.set("service", service.origin.origin);
    await page.goto(workbenchUrl.href);

    // Ensure the owner Explainer replica has completed its initial empty sync before publishing,
    // so the new publication arrives as a live delta and raises the terminal corner ready card.
    const explainersNav = page.getByRole("link", { name: "Explainers", exact: true });
    await expect(explainersNav).toBeVisible({ timeout: 25_000 });
    await explainersNav.click();
    await expect(page.getByText("Ask an agent to explain something")).toBeVisible({
      timeout: 15_000,
    });
    await page.goBack();

    const terminalInput = page.getByRole("textbox", { name: "Terminal input" });
    await expect(terminalInput).toBeVisible({ timeout: 25_000 });
    await terminalInput.focus();
    await expect(terminalInput).toBeFocused();
    await page.waitForTimeout(400);
    const ptyBaseline = readPtyState();

    // 1. Publish from the agent terminal via real `sigo explainer publish` and approve first-use consent.
    writeFileSync(releasePublish, "");
    await expect
      .poll(() => existsSync(publishStatus) && readFileSync(publishStatus, "utf8"), {
        timeout: 25_000,
      })
      .toBe("0");

    const consentCorner = page.locator('[data-slot="explainer-publication-consent-corner"]');
    await expect(
      consentCorner.getByRole("region", { name: "Keep Explainers on Sigo?" }),
    ).toBeVisible({ timeout: 20_000 });
    await expect(terminalInput).toBeFocused();
    expect(readPtyState()).toEqual(ptyBaseline);
    await consentCorner.getByRole("button", { name: "Keep on Sigo", exact: true }).click();
    await expect(consentCorner).toHaveCount(0, { timeout: 15_000 });

    // Confirm the approved outbox entry reached the Service with terminal provenance.
    await expect
      .poll(
        async () => {
          const reply = await service!.fetch("/v1/explainers", {
            headers: { Authorization: `Bearer ${ownerBearer}` },
          });
          if (reply.status !== 200) return 0;
          const body = z.object({ items: z.array(z.unknown()) }).parse(await reply.json());
          return body.items.length;
        },
        { timeout: 25_000 },
      )
      .toBe(1);

    // 2. Open from terminal corner ready card without stealing focus or changing PTY dimensions.
    const readyCard = page.locator('[data-slot="explainer-ready-card"]');
    await expect(readyCard).toBeVisible({ timeout: 25_000 });
    await expect(readyCard).toContainText(TITLE);
    await expect(terminalInput).toBeFocused();
    expect(readPtyState()).toEqual(ptyBaseline);

    await readyCard.getByRole("button", { name: /^Open/ }).click();
    const peek = page.getByRole("dialog", { name: "Explainer Peek" });
    await expect(peek).toBeVisible({ timeout: 15_000 });
    await expect(
      peek.frameLocator('iframe[title="Explainer content"]').getByText("idempotency"),
    ).toBeVisible({ timeout: 15_000 });
    expect(readPtyState()).toEqual(ptyBaseline);
    await page.keyboard.press("Escape");
    await expect(peek).toHaveCount(0);

    // End the initial publisher terminal and remove its conversation transcript (simulating returning
    // weeks later after the original conversation is gone) so follow-up delivery spawns a New agent.
    writeFileSync(exitPublisher, "");
    rmSync(join(stateDir, "codex-chat", `${codexChat}.json`), { force: true });
    rmSync(codexTranscript, { force: true });

    // 3. Leave terminal and find the Explainer again via Explainers list, search, and Command Palette.
    await page.getByRole("link", { name: "Explainers", exact: true }).click();
    await expect(page.getByRole("link", { name: new RegExp(TITLE) }).first()).toBeVisible({
      timeout: 15_000,
    });
    await expectNoSeriousAxeViolations(
      page.locator('[data-slot="explainers-view"]'),
      "Explainer list",
    );
    await saveThemedShots(page, "primary-list");

    const listSearch = page.getByRole("textbox", { name: "Search titles and text" });
    await listSearch.fill("idempotency");
    await expect(
      page
        .getByRole("list", { name: "Search results" })
        .getByRole("link", { name: new RegExp(TITLE) }),
    ).toBeVisible({ timeout: 15_000 });
    await listSearch.fill("");

    await page.getByRole("button", { name: "Jump to terminal or Space" }).click();
    const palette = page.getByRole("dialog", { name: "Command palette" });
    await palette.getByRole("combobox").fill("idempotency");
    const paletteHit = palette.getByRole("option", { name: new RegExp(TITLE) });
    await expect(paletteHit).toBeVisible({ timeout: 15_000 });
    await paletteHit.click();
    await expect(palette).toHaveCount(0);

    const readerFrame = page.frameLocator('iframe[title="Explainer content"]');
    await expect(readerFrame.getByRole("heading", { name: TITLE })).toBeVisible({
      timeout: 15_000,
    });
    await expectNoSeriousAxeViolations(
      page.locator('[data-slot="explainers-view"]'),
      "Explainer reader",
    );
    await saveThemedShots(page, "primary-reader");

    // 4. Ask a follow-up in the Reader; real Host daemon launches a New agent that replies via CLI.
    await readerFrame.locator("strong", { hasText: "idempotency" }).dblclick();
    const selectionToolbar = page.getByRole("toolbar", { name: "Selection" });
    await expect(selectionToolbar).toBeVisible({ timeout: 10_000 });
    await selectionToolbar.getByRole("button", { name: "Ask" }).click();
    const askDialog = page.getByRole("dialog", { name: "Ask a follow-up" });
    await expect(askDialog).toBeVisible();
    await askDialog
      .getByRole("textbox", { name: "Your question" })
      .fill("How do retries handle duplicate submissions?");
    await askDialog.getByRole("button", { name: "Send" }).click();
    await expect(askDialog).toHaveCount(0);

    await page.getByRole("button", { name: /Discussion, 1/ }).click();
    const discussionRail = page.getByRole("complementary", { name: "Discussion" });
    await expect(discussionRail.getByText(ANSWER_TEXT)).toBeVisible({ timeout: 45_000 });
    await expect(discussionRail.getByText("New agent", { exact: true })).toBeVisible();
    await expectNoSeriousAxeViolations(discussionRail, "Explainer discussion");
    await saveThemedShots(page, "primary-discussion");

    // 5. Share to Workspace "Payments".
    await page.getByRole("button", { name: "Only you Share" }).click();
    const shareDialog = page.getByRole("dialog", { name: "Share" });
    await expect(shareDialog).toBeVisible();
    await shareDialog.getByRole("combobox", { name: "Workspace" }).selectOption(workspaceId);
    await shareDialog.getByRole("switch", { name: "Share with Payments" }).click();
    await expect(page.getByRole("button", { name: "Payments Share" })).toBeVisible({
      timeout: 15_000,
    });
    await expectNoSeriousAxeViolations(shareDialog, "Share panel");

    // 6. Comment from a second authenticated Workspace member in an independent BrowserContext.
    const memberPage = await memberContext.newPage();
    await signInAs(memberPage, service, member.sessionToken);
    const memberUrl = new URL(webOrigin);
    memberUrl.searchParams.set("service", service.origin.origin);
    memberUrl.searchParams.set("workspaces", workspaceId);
    memberUrl.searchParams.set("tab", "explainers");
    await memberPage.goto(memberUrl.href);
    await memberPage.getByRole("link", { name: new RegExp(TITLE) }).click();
    const memberFrame = memberPage.frameLocator('iframe[title="Explainer content"]');
    await expect(memberFrame.getByText("backoff")).toBeVisible({ timeout: 15_000 });
    await memberFrame.locator("strong", { hasText: "backoff" }).dblclick();
    const memberToolbar = memberPage.getByRole("toolbar", { name: "Selection" });
    await memberToolbar.getByRole("button", { name: "Comment" }).click();
    const commentForm = memberPage.getByRole("form", { name: "Write a comment" });
    await commentForm
      .getByRole("textbox", { name: "Comment" })
      .fill("Should we cap retry backoff at 30 seconds?");
    await commentForm.getByRole("button", { name: "Post comment" }).click();

    await page.bringToFront();
    await page.keyboard.press("Escape");
    await discussionRail.getByRole("tab", { name: /Comments/ }).click();
    await expect(
      discussionRail.getByText("Should we cap retry backoff at 30 seconds?"),
    ).toBeVisible({ timeout: 15_000 });

    // 7. Approve public as Owner (real OAuth app_session).
    await page.getByRole("button", { name: "Payments Share" }).click();
    await expect(shareDialog).toBeVisible();
    await shareDialog.getByRole("button", { name: "Review and turn on…" }).click();
    const reviewDialog = page.getByRole("dialog", { name: "Make this page public" });
    await expect(reviewDialog.getByText("No secrets found by automatic check")).toBeVisible({
      timeout: 15_000,
    });
    await expectNoSeriousAxeViolations(reviewDialog, "Public review dialog");
    await saveThemedShots(page, "primary-public-review");

    await reviewDialog.getByRole("button", { name: "Make v1 public" }).click();
    await expect(reviewDialog).toHaveCount(0);
    const publicShareButton = page.getByRole("button", { name: "Payments, public v1 Share" });
    await expect(publicShareButton).toBeVisible({ timeout: 15_000 });
    if (!(await shareDialog.isVisible())) await publicShareButton.click();
    const publicHref = await shareDialog
      .locator(`[title^='${PUBLIC_ORIGIN}/e/']`)
      .getAttribute("title");
    expect(publicHref).toBeTruthy();

    // 8. External anonymous read via sigo-explainer-public Worker.
    const publicWorker = await service.miniflare.getWorker("sigo-explainer-public");
    await outsideContext.route(`${PUBLIC_ORIGIN}/**`, async (route) => {
      const response = await publicWorker.fetch(route.request().url());
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
    const outsidePage = await outsideContext.newPage();
    await outsidePage.goto(publicHref!);
    const outsideFrame = outsidePage.frameLocator('iframe[title="Explainer content"]');
    await expect(outsideFrame.getByText("idempotency")).toBeVisible({ timeout: 15_000 });
    await expect(outsideFrame.locator("body")).not.toHaveAttribute("data-script-ran");
    expect(
      await outsideFrame.locator("body").evaluate((node) => node.ownerDocument.defaultView?.origin),
    ).toBe("null");
    await expect(outsidePage.getByRole("contentinfo")).toContainText(
      "Content is not verified by Sigo",
    );
    await expectNoSeriousAxeViolations(outsidePage.locator("body"), "Public Explainer page");
    await saveThemedShots(outsidePage, "primary-public-page");

    // 9. Turn off public link as Owner and verify immediate 404 "This link is turned off".
    await page.bringToFront();
    if (!(await shareDialog.isVisible())) await publicShareButton.click();
    await shareDialog.getByRole("switch", { name: "Public link" }).click();
    await shareDialog.getByRole("button", { name: "Turn off", exact: true }).click();
    await expect(page.getByRole("button", { name: "Payments Share" })).toBeVisible({
      timeout: 15_000,
    });

    const revokedResponse = await publicWorker.fetch(publicHref!);
    expect(revokedResponse.status).toBe(404);
    await outsidePage.reload();
    await expect(
      outsidePage.getByRole("heading", { name: "This link is turned off" }),
    ).toBeVisible();
    await expect(outsidePage).toHaveTitle("This link is turned off");
    await expect(outsidePage.locator("body")).not.toContainText(TITLE);
  } finally {
    await cleanUp(
      () => memberContext.close(),
      () => outsideContext.close(),
      () => daemon?.stop(),
      () => core?.stop(),
      () => service?.dispose(),
      () => web.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
