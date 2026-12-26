import { expect, test } from "vitest";

import { readServerAddress } from "./server-address.ts";

test.each([
  ["https://wiki.acme.example/mcp", "https://wiki.acme.example/mcp"],
  [" wiki.acme.example/mcp ", "https://wiki.acme.example/mcp"],
  ["http://127.0.0.1:4000/mcp", "http://127.0.0.1:4000/mcp"],
])("%s is an address", (typed, url) => {
  expect(readServerAddress(typed)).toEqual({ kind: "url", url });
});

test.each(["npx -y @acme/wiki-mcp", "uvx", "./server.sh", '{"command":"node"}'])(
  "%s is a command",
  (typed) => {
    expect(readServerAddress(typed).kind).toBe("command");
  },
);

test.each(["file:///etc/passwd", "https://", "ssh://host"])("%s is no address", (typed) => {
  expect(readServerAddress(typed).kind).toBe("invalid");
});
