import { readRelayOrigin } from "@sigo/relay/contract";
import { isInviteLinkToken } from "@sigo/workspaces/contract";

// Parses Universal Links (`https://<host>/join/<token>`, local dev `http://127.0.0.1:<port>/join/<token>`)
// and custom scheme deep links (`sigo://join/<token>`) for both email invitations and `lnk_`-prefixed Invite links.

export interface ParsedWorkspaceJoinLink {
  readonly token: string;
  readonly source: "invitation" | "link";
  readonly service?: URL;
}

const VALID_TOKEN = /^[A-Za-z0-9_-]{1,256}$/;

function decodeSingleSegment(segment: string): string | null {
  if (!segment) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(segment);
  } catch {
    return null;
  }
  return VALID_TOKEN.test(decoded) ? decoded : null;
}

function readOptionalService(url: URL): URL | undefined | "invalid" {
  const values = url.searchParams.getAll("service");
  if (values.length === 0) return undefined;
  if (values.length > 1) return "invalid";
  const parsed = readRelayOrigin(values[0]);
  return parsed ?? "invalid";
}

export function parseWorkspaceJoinLink(input: string): ParsedWorkspaceJoinLink | null {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    return null;
  }

  let rawToken: string | undefined;
  if (url.protocol === "sigo:") {
    if (url.hostname !== "join") return null;
    const segments = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (segments.length !== 1) return null;
    rawToken = segments[0];
  } else if (
    url.protocol === "https:" ||
    (url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost"))
  ) {
    const segments = url.pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (segments.length !== 2 || segments[0] !== "join") return null;
    rawToken = segments[1];
  } else {
    return null;
  }

  const token = rawToken ? decodeSingleSegment(rawToken) : null;
  if (!token) return null;

  const service = readOptionalService(url);
  if (service === "invalid") return null;

  return {
    token,
    source: isInviteLinkToken(token) ? "link" : "invitation",
    ...(service !== undefined && { service }),
  };
}
