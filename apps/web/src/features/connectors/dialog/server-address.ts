// What somebody typed as the address of a server (DeskAddConnector board, `urlCommand`).

export type ServerAddress =
  | { readonly kind: "url"; readonly url: string }
  | { readonly kind: "command" }
  | { readonly kind: "invalid" };

/** Programs that the instructions of an MCP server start it with. */
const COMMANDS = new Set([
  "npx",
  "uvx",
  "uv",
  "node",
  "bunx",
  "pnpm",
  "python",
  "python3",
  "docker",
]);

export function readServerAddress(typed: string): ServerAddress {
  const text = typed.trim();
  const [first = ""] = text.split(/\s/);
  if (/\s/.test(text) || COMMANDS.has(first) || /^[./~{]/.test(text)) return { kind: "command" };
  const address = /^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`;
  if (!URL.canParse(address)) return { kind: "invalid" };
  const url = new URL(address);
  // The Host daemon decides about http: it takes only an address on the computer itself.
  return /^https?:$/.test(url.protocol) && url.hostname
    ? { kind: "url", url: url.href }
    : { kind: "invalid" };
}
