import { createHash } from "node:crypto";

const sessionToken = /^[A-Za-z0-9_-]{43}$/;

export function accessSessionCookie(origin: URL): {
  read: (header: string | undefined) => string | undefined;
  forRequest(token: string | null): string | undefined;
  set(token: string, maxAge: number): string;
  update(setCookie: string | undefined): string | null | undefined;
} {
  const secure = origin.protocol === "https:";
  // Cookie scope ignores port; distinct Environments on the same host use distinct cookie names.
  const originId = createHash("sha256").update(origin.origin).digest("hex").slice(0, 24);
  const name = `${secure ? "__Host-" : ""}sigo_session_${originId}`;

  function read(header: string | undefined): string | undefined {
    return header
      ?.split(";")
      .map((cookie) => cookie.trim())
      .find((cookie) => cookie.startsWith(name + "="))
      ?.slice(name.length + 1);
  }

  return {
    read,
    forRequest(token: string | null): string | undefined {
      if (token === null) return undefined;
      if (!sessionToken.test(token)) throw new Error("Invalid access session token.");
      return `${name}=${token}`;
    },
    set(token: string, maxAge: number) {
      const flags = secure ? "; Secure" : "";
      return `${name}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${flags}`;
    },
    update(setCookie: string | undefined): string | null | undefined {
      const token = read(setCookie);
      return token === "" ? null : token;
    },
  };
}
