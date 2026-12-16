import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test, type ElectronApplication, type Page } from "@playwright/test";

import { HostDaemonClient } from "../../apps/desktop/src/host-daemon-client.ts";
import { HostDaemonEnvironment } from "../../apps/desktop/src/host-daemon-environment.ts";
import { createTestAccount } from "../../apps/server/test/accounts.ts";
import {
  createBot,
  getBot,
  sendBotMessage,
  type BotApiTransport,
} from "../../contexts/bots/src/client.ts";
import { botReplyText } from "../../contexts/bots/src/contract.ts";
import { detectCliAgents, updateModelSlots } from "../../contexts/model-access/src/client.ts";
import { codingPlanTarget } from "../../contexts/model-access/src/contract.ts";
import { terminalDirectorySchema } from "../../contexts/terminals/src/contract.ts";
import { startAccountSite, type AccountSite } from "./account-fixture.ts";
import { cleanUp, seedSinglePaneSpace, startCore } from "./core-fixture.ts";
import { launchDesktop } from "./desktop-fixture.ts";
import {
  createDevice,
  environmentRequest,
  openTestChannel,
  proveGrant,
  type TestEnvironmentChannel,
} from "./environment-client.ts";
import { runDevices, runHostDaemon } from "./host-daemon-fixture.ts";
import { openDeviceRecords, type RecordsChannel } from "./records-channel.ts";

/** A local model process with a turn that stays active until the test releases it. */
function prepareModel(root: string) {
  const bin = join(root, "bin");
  const started = join(root, "model-started");
  const finish = join(root, "model-finish");
  mkdirSync(bin);
  for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
    writeFileSync(join(root, profile), 'export PATH="$HOME/bin:/usr/bin:/bin"\n');
  }
  writeFileSync(
    join(bin, "codex"),
    `#!/bin/sh
case "$1" in
  --version) echo 'codex 1.0.0'; exit 0 ;;
  login) exit 0 ;;
  exec) ;;
  *) exit 1 ;;
esac
cat >/dev/null
: >"$HOME/model-started"
while [ ! -f "$HOME/model-finish" ]; do sleep 0.1; done
printf '%s\\n' '{"type":"item.completed","item":{"type":"agent_message","text":"Finished after Desktop quit."}}' '{"type":"turn.completed"}'
`,
    { mode: 0o700 },
  );
  return { started, complete: () => writeFileSync(finish, "") };
}

function desktopBots(page: Page): BotApiTransport {
  return {
    async postJson(path, body) {
      return page.evaluate(
        async ({ path, body }) => {
          const response = await fetch(path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          if (!response.ok)
            throw new Error(
              `Desktop Bot request failed (${response.status}): ${await response.text()}`,
            );
          return response.json() as Promise<unknown>;
        },
        { path, body },
      );
    },
    openStream() {
      throw new Error("The fixture uses unary Bot requests.");
    },
  };
}

test("paired phone keeps its live terminal and an active Bot finishes after Desktop quits @desktop", async () => {
  test.skip(
    process.env.SIGO_TEST_DESKTOP !== "1" || !process.env.SIGO_TEST_HC,
    "Requires Electron and an isolated real core.",
  );
  test.setTimeout(150_000);
  const root = mkdtempSync("/tmp/sg-desk-");
  const model = prepareModel(root);
  const stateDirectory = join(root, "state");
  let core: Awaited<ReturnType<typeof startCore>> | undefined;
  let site: AccountSite | undefined;
  let app: ElectronApplication | undefined;
  let daemon: ReturnType<typeof runHostDaemon> | undefined;
  let phoneSession: TestEnvironmentChannel | undefined;
  let records: RecordsChannel | undefined;
  try {
    core = await startCore(join(root, "core"), "managed-probe");
    await seedSinglePaneSpace(core.socketPath);
    site = await startAccountSite();
    const { service } = site;
    const env = {
      HOME: root,
      PATH: process.env.PATH,
      SIGO_STATE_DIR: stateDirectory,
      HC_SOCKET: core.socketPath,
      SIGO_SERVICE_ORIGIN: service.origin.origin,
    };

    app = await launchDesktop(root, service.origin, { env });
    const legacy = new HostDaemonEnvironment(new HostDaemonClient({ stateDirectory }).session());
    await expect(async () => {
      await legacy.local();
    }).toPass({ timeout: 15_000 });
    const { id: environmentId } = await legacy.local();
    const account = await createTestAccount(await service.d1());
    const headers = { Authorization: `Bearer ${account.sessionToken}` };
    await legacy.link(service.origin, account.sessionToken);
    let pin: string | undefined;
    await expect(async () => {
      const response = await service.fetch("/v1/account/environments", { headers });
      expect(response.status).toBe(200);
      const { environments } = (await response.json()) as {
        environments: { id: string; online: boolean; publicKey: string }[];
      };
      pin = environments.find(
        (candidate) => candidate.id === environmentId && candidate.online,
      )?.publicKey;
      expect(pin).toBeDefined();
    }).toPass({ timeout: 20_000 });
    if (!pin) throw new Error("Missing Environment key.");
    const auth = await service.fetch("/api/auth/token", { headers });
    const { token: accountToken } = (await auth.json()) as { token: string };
    const target = {
      environmentId,
      pin,
      accountToken,
      relay: service.relayOrigin,
      webOrigin: site.webOrigin,
      account: { service: service.origin, session: account.sessionToken },
    };
    const device = await createDevice();
    const granted = await service.fetch(`/v1/account/environments/${environmentId}/grant`, {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({ key: device.key }),
    });
    expect(granted.status).toBe(200);
    const { grant } = (await granted.json()) as { grant: string };
    const paired = await environmentRequest(target, "/api/grant", {
      ...(await proveGrant(target, device)),
      grant,
      device: { name: "Paired phone", kind: "phone" },
    });
    expect(paired.status).toBe(200);
    if (!paired.session) throw new Error("Missing paired phone session.");
    paired.session.close();
    await app.close();
    app = undefined;

    // Exercise the release executable in the real managed startup mode through a fixture that
    // owns the process. Service registration is intentionally outside this test's OS boundary.
    daemon = runHostDaemon({ ...env, SIGO_DAEMON_MANAGED: "1" }, 20_000);
    await daemon.origin;
    app = await launchDesktop(root, service.origin, {
      env: { ...env, SIGO_DESKTOP_DAEMON_MODE: "external" },
    });
    const desktop = await app.firstWindow();
    await expect(desktop.getByRole("link", { name: "managed-probe", exact: true })).toBeVisible();
    expect(
      await app.evaluate(({ app }) =>
        app.getAppMetrics().filter((metric) => metric.name === "Sigo Host daemon"),
      ),
    ).toHaveLength(0);
    expect(runDevices(env).output.match(/Paired phone/g)).toHaveLength(1);

    let coreId: string | undefined;
    await expect(async () => {
      const connection = await openTestChannel(target, device);
      try {
        expect(connection.status.status).toBe("trusted");
        const directory = await environmentRequest(
          target,
          "/api/terminals",
          {},
          connection.session,
        );
        expect(directory.status).toBe(200);
        coreId = terminalDirectorySchema
          .parse(directory.body)
          .cores.find(({ terminals }) => terminals.some(({ address }) => address === "t7"))?.coreId;
        expect(coreId).toBeDefined();
        phoneSession = connection.session;
      } finally {
        if (phoneSession !== connection.session) connection.session.close();
      }
    }).toPass({ timeout: 20_000 });
    if (!phoneSession || !coreId) throw new Error("Missing trusted phone channel or terminal.");
    const readProbe = core.probe;
    const original = await readProbe();
    // Finish the Desktop's initial terminal focus before handing input to the phone.
    const terminal = desktop.getByRole("region", { name: "Terminal screen" });
    await terminal.click();
    await expect(terminal.getByRole("textbox", { name: "Terminal input" })).toBeFocused();
    const desktopInput = "desktop-before-phone";
    await desktop.keyboard.type(desktopInput);
    const desktopKeys = original.keys + Buffer.from(desktopInput).toString("hex");
    await expect.poll(readProbe).toMatchObject({ pid: original.pid, keys: desktopKeys });

    const bots = desktopBots(desktop);
    await detectCliAgents(bots);
    const { bot } = await createBot(bots, {
      name: "Managed Bot",
      preset: "blank",
      avatar: { seed: 8, tone: 2 },
    });
    await updateModelSlots(bots, { botId: bot.id, brain: codingPlanTarget("codex") });
    await sendBotMessage(bots, {
      botId: bot.id,
      text: "Wait for Desktop to quit.",
      operationId: "desktop-quit",
    });
    await expect.poll(() => existsSync(model.started)).toBe(true);

    const channel = await openDeviceRecords(target, device, phoneSession);
    const phone = channel.channel;
    records = phone;
    if (!phone)
      throw new Error(`Cannot open the paired phone's terminal stream (${channel.status}).`);
    const reference = { environmentId: target.environmentId, coreId, address: "t7" };
    phone.send({ kind: "mount", mountId: 1, visible: true, reference });
    expect(await phone.control(1, 0)).toMatchObject({
      owner: "other",
      holder: { kind: "computer" },
    });
    phone.send({ kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 });
    const control = await phone.control(1, 1);
    expect(control).toMatchObject({ owner: "self", take: "taken" });
    const duringLease = phone.records.length;

    let expectedKeys = desktopKeys;
    const sendPhoneInput = async (seq: number, text: string) => {
      const data = Buffer.from(text);
      expectedKeys += data.toString("hex");
      phone.send({ kind: "input", mountId: 1, epoch: control.epoch, seq, data });
      await expect
        .poll(async () => ({
          receipt: phone.records.find(
            (record) => record.kind === "input_receipt" && record.seq === seq,
          ),
          probe: await readProbe(),
          echoed: phone.output(1).includes(`KEYS[${expectedKeys}]`),
        }))
        .toMatchObject({
          receipt: { mountId: 1, seq, result: "accepted" },
          probe: { pid: original.pid, keys: expectedKeys },
          echoed: true,
        });
    };

    await sendPhoneInput(1, "phone-before-desktop-quit");
    await app.close();
    app = undefined;
    expect(desktop.isClosed()).toBe(true);
    model.complete();

    // Use the same channel, mount, and epoch after Quit. There is only one phone takeover.
    await sendPhoneInput(2, "phone-after-desktop-quit");
    const continuing = phone.records.slice(duringLease);
    expect(continuing.filter((record) => record.kind === "unmounted")).toEqual([]);
    for (const record of continuing) {
      if (record.kind === "control")
        expect(record).toMatchObject({ owner: "self", epoch: control.epoch });
    }
    await test.info().attach("phone-control-continuity", {
      body: JSON.stringify({
        daemonPid: daemon.pid,
        terminalPid: original.pid,
        mountId: control.mountId,
        epoch: control.epoch,
        receipts: continuing.filter((record) => record.kind === "input_receipt"),
      }),
      contentType: "application/json",
    });
    const owner = new HostDaemonClient({ stateDirectory }).session();
    await expect
      .poll(async () => {
        const detail = await getBot(
          {
            ...bots,
            async postJson(path, body) {
              const response = await owner.fetch({
                method: "POST",
                path,
                contentType: "application/json",
                body: Buffer.from(JSON.stringify(body)),
                signal: AbortSignal.timeout(5_000),
              });
              if (!response.ok) throw new Error(`Bot detail failed (${response.status}).`);
              return response.json();
            },
          },
          bot.id,
        );
        return detail.items.some(
          (item) =>
            item.kind === "assistant_message" &&
            botReplyText(item.parts) === "Finished after Desktop quit.",
        );
      })
      .toBe(true);
  } finally {
    await cleanUp(
      model.complete,
      () => records?.close(),
      () => phoneSession?.close(),
      () => app?.close(),
      () => daemon?.stop(),
      () => core?.stop(),
      () => site?.dispose(),
      () => rmSync(root, { recursive: true, force: true }),
    );
  }
});
