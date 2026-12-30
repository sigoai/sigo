import { randomUUID } from "node:crypto";
// Launches the built API Worker (apps/server/dist) and Relay Worker (apps/relay/dist) in Miniflare
// on ephemeral loopback ports, seeds a test account, PAT, workspace, and document, prints connection
// details as one JSON line on stdout, and disposes cleanly when stdin closes.
import { createServer } from "node:net";
import process from "node:process";

import { createTestAccount } from "../../../../apps/server/test/accounts.ts";
import { fakeGitHub } from "../../../../apps/server/test/fake-github.ts";
import { startService } from "../../../../apps/server/test/service.ts";
import { createdPersonalAccessTokenSchema } from "../../../../contexts/accounts/src/contract.ts";
import { CREATE_DOCUMENT_MUTATION } from "../../../../contexts/documents/src/contract.ts";
import {
  WORKSPACE_SYNC_CONTRACT_HEADER,
  WORKSPACE_SYNC_CONTRACT_VERSION,
  WORKSPACES_PATH,
  workspaceSchema,
  workspaceSyncRpcBasePath,
} from "../../../../contexts/workspaces/src/contract.ts";

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Failed to bind ephemeral loopback port."));
        return;
      }
      const { port } = address;
      server.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

const port = await freePort();
const relayPort = await freePort();
const github = fakeGitHub();
const service = await startService({
  origin: `http://127.0.0.1:${port}`,
  port,
  relayPort,
  webOrigin: "https://web.example.test",
  outbound: (request) => github.outbound(request),
  ...(process.env.SIGO_CLOUD_ADMIN_SECRET
    ? { bindings: { SIGO_CLOUD_ADMIN_SECRET: process.env.SIGO_CLOUD_ADMIN_SECRET } }
    : {}),
});

async function shutdown(code = 0) {
  await service.dispose().catch(() => undefined);
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

try {
  const account = await createTestAccount(await service.d1(), {
    name: "Ada Lovelace",
    email: "ada@example.test",
  });

  const patRes = await service.fetch("/api/auth/personal-access-token/create", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "Rust contract test", expiresInDays: 30 }),
  });
  if (patRes.status !== 200) {
    throw new Error(`Failed to create PAT: HTTP ${patRes.status}`);
  }
  const pat = createdPersonalAccessTokenSchema.parse(await patRes.json());

  const wsRes = await service.fetch(WORKSPACES_PATH, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ name: "Contract Space", key: "CTR", color: "tile-1" }),
  });
  if (wsRes.status !== 200 && wsRes.status !== 201) {
    throw new Error(`Failed to create Workspace: HTTP ${wsRes.status} ${await wsRes.text()}`);
  }
  const workspace = workspaceSchema.parse(await wsRes.json());

  const documentId = randomUUID();
  const docRes = await service.fetch(`${workspaceSyncRpcBasePath(workspace.id)}/mutate`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${account.sessionToken}`,
      "Content-Type": "application/json",
      [WORKSPACE_SYNC_CONTRACT_HEADER]: String(WORKSPACE_SYNC_CONTRACT_VERSION),
    },
    body: JSON.stringify({
      json: {
        mutationId: randomUUID(),
        type: CREATE_DOCUMENT_MUTATION,
        payload: { id: documentId, title: "Contract Spec" },
      },
    }),
  });
  if (docRes.status !== 200) {
    throw new Error(`Failed to create Document: HTTP ${docRes.status} ${await docRes.text()}`);
  }

  process.stdout.write(
    `${JSON.stringify({
      serviceOrigin: service.origin.origin,
      relayOrigin: service.relayOrigin.origin,
      accountId: account.accountId,
      accountName: account.name,
      accountEmail: account.email,
      sessionToken: account.sessionToken,
      pat: pat.token,
      patExpiresAt: pat.expiresAt,
      workspaceId: workspace.id,
      documentId,
    })}\n`,
  );

  process.stdin.resume();
  await new Promise((resolve) => process.stdin.once("end", resolve));
  await shutdown(0);
} catch (error) {
  console.error(error);
  await shutdown(1);
}
