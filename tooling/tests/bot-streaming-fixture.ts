import { once } from "node:events";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { join } from "node:path";

export async function startScriptedClaude(home: string) {
  let imageRequests = 0;
  let reply: ServerResponse | undefined;
  let requestCount = 0;
  const server = createServer((request, response) => {
    if (request.url === "/image.png") imageRequests++;
    if (request.url !== "/reply" || ++requestCount !== 1) {
      response.writeHead(404).end();
      return;
    }
    reply = response;
    response.writeHead(200, { "Content-Type": "application/x-ndjson" });
    response.flushHeaders();
  });
  const listening = once(server, "listening");
  server.listen(0, "127.0.0.1");
  await listening;
  try {
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing HTTP port");
    const origin = `http://127.0.0.1:${address.port}`;
    const bin = join(home, "bin");
    mkdirSync(bin);
    const script = join(bin, "fake-streaming-claude.mts");
    copyFileSync(new URL("./fake-streaming-claude.ts", import.meta.url), script);
    writeFileSync(
      join(bin, "claude"),
      `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} ${origin} "$@"\n`,
      { mode: 0o755 },
    );
    // Restrict discovery to the fake Claude and system shell tools.
    for (const profile of [".zprofile", ".bash_profile", ".profile"]) {
      writeFileSync(join(home, profile), `export PATH="${bin}:/usr/bin:/bin"\n`);
    }
    return {
      imageUrl: `${origin}/image.png`,
      imageRequests: () => imageRequests,
      connected: () => reply !== undefined,
      disconnected: () => reply?.destroyed === true,
      send(text: string) {
        if (!reply || reply.destroyed || reply.writableEnded) {
          throw new Error("Claude is no longer waiting for the next text chunk");
        }
        reply.write(`${JSON.stringify(text)}\n`);
      },
      finish() {
        if (!reply || reply.destroyed) throw new Error("Claude disconnected before completion");
        reply.end();
      },
      dispose() {
        server.close();
        server.closeAllConnections();
      },
    };
  } catch (error) {
    server.close();
    throw error;
  }
}
