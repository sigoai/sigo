#!/usr/bin/env node
// Local verification APNs forwarder: local workerd (wrangler dev / Miniflare) only sends HTTP/1.1, while APNs requires HTTP/2.
// Point the local Worker's APNS_ORIGIN here (http://127.0.0.1:<port>); it selects the sandbox or production host based on
// x-sigo-apns-environment, forwards verbatim over HTTP/2, and logs each request's pushType, priority, and body as JSON Lines
// to stdout as evidence that APNs requests contain only counts and ciphertext. Modifies nothing and holds no keys.
//
// Usage: node tooling/apns-forwarder/forward.mjs [port, default 8790]
import { createServer } from "node:http";
import { connect } from "node:http2";

const HOSTS = {
  sandbox: "https://api.sandbox.push.apple.com",
  production: "https://api.push.apple.com",
};
const FORWARDED = [
  "authorization",
  "apns-push-type",
  "apns-topic",
  "apns-priority",
  "apns-expiration",
];
const port = Number(process.argv[2] ?? 8790);
const sessions = new Map();

function session(origin) {
  let current = sessions.get(origin);
  if (!current || current.closed || current.destroyed) {
    current = connect(origin);
    current.on("error", () => sessions.delete(origin));
    sessions.set(origin, current);
  }
  return current;
}

const server = createServer(async (incoming, outgoing) => {
  const chunks = [];
  for await (const chunk of incoming) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  const environment =
    incoming.headers["x-sigo-apns-environment"] === "production" ? "production" : "sandbox";
  const headers = { ":method": incoming.method ?? "POST", ":path": incoming.url ?? "/" };
  for (const name of FORWARDED) if (incoming.headers[name]) headers[name] = incoming.headers[name];
  headers["content-type"] = "application/json";
  const stream = session(HOSTS[environment]).request(headers);
  stream.end(body);
  let status = 502;
  const reply = [];
  stream.on("response", (response) => (status = Number(response[":status"])));
  stream.on("data", (chunk) => reply.push(chunk));
  stream.on("error", () => {
    outgoing.writeHead(502).end();
  });
  stream.on("end", () => {
    const text = Buffer.concat(reply).toString();
    console.log(
      JSON.stringify({
        at: new Date().toISOString(),
        environment,
        pushType: headers["apns-push-type"],
        priority: headers["apns-priority"],
        status,
        body: body.toString(),
        ...(text && { reply: text }),
      }),
    );
    outgoing.writeHead(status, { "content-type": "application/json" }).end(text);
  });
});
server.listen(port, "127.0.0.1", () => console.error(`APNs 转发器：http://127.0.0.1:${port}`));
