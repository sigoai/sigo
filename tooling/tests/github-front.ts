import { createServer, request as httpRequest, type Server } from "node:http";
import { connect, createServer as createTcpServer } from "node:net";

import { GITHUB_AUTHORIZE_URL, type fakeGitHub } from "../../apps/server/test/fake-github.ts";

// Front proxy of a local Service: a real browser that the Service sends to GitHub's authorize page comes straight back
// with a code from the fake GitHub, as if the user had clicked "Authorize". Everything else is forwarded verbatim.

function tryPort(port: number): Promise<number | undefined> {
  return new Promise((resolve) => {
    const server = createTcpServer();
    server.once("error", () => resolve(undefined));
    server.listen(port, "127.0.0.1", () => {
      const address = server.address();
      server.close(() =>
        resolve(typeof address === "object" && address ? address.port : undefined),
      );
    });
  });
}

const PREFERRED_ATTEMPTS = 20;

/** The first free port from `preferred` on, so that instances side by side keep their ports; without it one from the OS. */
export async function freePort(preferred = 0): Promise<number> {
  const attempts = preferred > 0 ? PREFERRED_ATTEMPTS : 0;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const port = await tryPort(preferred + attempt);
    if (port) return port;
  }
  const port = await tryPort(0);
  if (!port) throw new Error("No free port.");
  return port;
}

export async function startGitHubFront({
  port,
  target,
  github,
}: {
  port: number;
  /** Listen port of the API Worker. */
  target: number;
  github: ReturnType<typeof fakeGitHub>;
}): Promise<Server> {
  function rewriteLocation(location: string | undefined) {
    if (!location?.startsWith(GITHUB_AUTHORIZE_URL)) return location;
    const authorize = new URL(location);
    const callback = new URL(authorize.searchParams.get("redirect_uri") ?? "");
    callback.searchParams.set("code", github.authorize());
    callback.searchParams.set("state", authorize.searchParams.get("state") ?? "");
    return callback.href;
  }

  const proxy = createServer((incoming, outgoing) => {
    const forward = httpRequest(
      {
        host: "127.0.0.1",
        port: target,
        method: incoming.method,
        path: incoming.url,
        headers: incoming.headers,
      },
      (response) => {
        const headers = { ...response.headers };
        const location = rewriteLocation(response.headers.location);
        if (location) headers.location = location;
        outgoing.writeHead(response.statusCode ?? 502, headers);
        response.pipe(outgoing);
      },
    );
    forward.on("error", () => outgoing.destroy());
    incoming.pipe(forward);
  });
  // Forward WebSocket upgrades (sync, collaboration, Host daemon ingress, mobile tunnel) as raw bytes.
  proxy.on("upgrade", (incoming, socket, head) => {
    const upstream = connect(target, "127.0.0.1", () => {
      let raw = `${incoming.method} ${incoming.url} HTTP/1.1\r\n`;
      for (let index = 0; index < incoming.rawHeaders.length; index += 2)
        raw += `${incoming.rawHeaders[index]}: ${incoming.rawHeaders[index + 1]}\r\n`;
      upstream.write(raw + "\r\n");
      upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(port, "127.0.0.1", resolve);
  });
  return proxy;
}
