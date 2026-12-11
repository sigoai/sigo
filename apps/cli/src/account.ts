import { randomUUID } from "node:crypto";

import { confirm } from "@clack/prompts";
import type { AccountApi } from "@sigo/accounts/client";

import {
  accountApi,
  accountIdentity,
  accountService,
  checkLocalAccount,
  personalToken,
  resolveAccount,
  stored,
} from "./account-session.ts";
import { browserSignIn } from "./browser-sign-in.ts";
import { linkEffectiveAccount, readTokenInput } from "./computer-link.ts";
import type { CliContext } from "./context.ts";
import { accountCredentialStore, type AccountCredential } from "./credential-store.ts";
import { CliFailure } from "./output.ts";

async function releaseSession(api: AccountApi) {
  await api.signOut(AbortSignal.timeout(2000)).catch(() => {
    // Local credential removal succeeds even if the Service cannot revoke the session.
  });
}

export async function login(
  context: CliContext,
  flags: { token: string | undefined; tokenStdin: boolean; noBrowser: boolean },
): Promise<void> {
  const explicitToken = await readTokenInput(flags, "sigo login");
  if (process.env.SIGO_TOKEN !== undefined) {
    if (explicitToken !== undefined)
      throw new CliFailure("usage", "Unset SIGO_TOKEN before saving a credential.", "sigo login");
    const { account } = await resolveAccount(context, { local: true });
    await context.output.result(
      { type: "login", account },
      `Signed in as ${account.name} (${account.email}) for this process via SIGO_TOKEN.`,
    );
    return;
  }

  const service = accountService();
  const store = await stored(() => accountCredentialStore(context, service));
  const previous = await stored(() => store.read());
  const session =
    explicitToken === undefined
      ? await browserSignIn(context, service, flags.noBrowser)
      : undefined;
  const credential: AccountCredential = session
    ? { kind: "session", bearer: session.token }
    : personalToken(explicitToken ?? "");
  const api = accountApi(service, credential);
  const account = session?.user ?? (await accountIdentity(api, credential));
  let link;
  try {
    link = checkLocalAccount(context, service, account.id);
    if (previous && previous.accountId !== account.id) {
      const { forgetLocalReplica } = await import("./workspace-replica-logout.ts");
      await forgetLocalReplica(context, service, previous);
    }
    await stored(() =>
      store.write({ ...credential, accountId: account.id, receiptId: randomUUID() }),
    );
  } catch (error) {
    if (session) await releaseSession(api);
    throw error;
  }

  const { requestWorkspaceReplica } = await import("@sigo/host-daemon/workspace-replica-client");
  await requestWorkspaceReplica(context.stateDirectory, {
    action: "catalog",
    service: service.origin,
  }).catch(() => {
    // The first Workspace command can initialize the replica after the daemon starts.
  });

  if (previous?.kind === "session" && previous.bearer !== credential.bearer)
    await releaseSession(accountApi(service, previous));

  if (!link && session && process.stdin.isTTY && process.stderr.isTTY && !context.output.json) {
    const answer = await confirm({
      message: "Link this Computer to your Sigo account?",
      initialValue: false,
      output: process.stderr,
    });
    if (answer === true) {
      await linkEffectiveAccount(context, { service, credential });
    }
  }
  await context.output.result(
    { type: "login", account },
    `Signed in as ${account.name} (${account.email}).`,
  );
}

export async function whoami(context: CliContext): Promise<void> {
  const { account, service, source } = await resolveAccount(context, { local: true });
  await context.output.result(
    { type: "whoami", account, service: service.origin, source },
    `${account.name} (${account.email}) on ${service.host}${source === "environment" ? " via SIGO_TOKEN" : ""}.`,
  );
}

export async function logout(context: CliContext): Promise<void> {
  const service = accountService();
  const credential = await stored(async () => {
    const store = await accountCredentialStore(context, service);
    const previous = await store.read();
    if (previous) {
      const { forgetLocalReplica } = await import("./workspace-replica-logout.ts");
      await forgetLocalReplica(context, service, previous);
    }
    await store.clear();
    return previous;
  });
  if (credential?.kind === "session") await releaseSession(accountApi(service, credential));
  if (process.env.SIGO_TOKEN !== undefined)
    context.output.progress("Unset SIGO_TOKEN to stop authenticating with it.");
  await context.output.result({ type: "logout" }, "Cleared the stored Sigo account credential.");
}
