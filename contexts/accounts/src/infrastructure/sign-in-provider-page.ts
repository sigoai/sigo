import type { AccountProvider } from "../contract.ts";
import type { AccountServiceConfig } from "./auth.ts";

export const PROVIDER_LABEL: Record<AccountProvider, string> = {
  github: "GitHub",
  google: "Google",
  apple: "Apple",
};

export function enabledDesktopProviders(config: AccountServiceConfig): AccountProvider[] {
  const desktop = (["github", "google"] as const).filter((provider) =>
    Boolean(config.providers[provider]),
  );
  if (desktop.length > 0) return desktop;
  return config.apple ? ["apple"] : [];
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function renderProviderChooser(
  providers: readonly AccountProvider[],
  state: string,
  challenge: string,
  path: string,
  title: string,
): string {
  const params = new URLSearchParams({ state, code_challenge: challenge }).toString();
  const links = providers
    .map((provider) => {
      const href = escapeHtml(`${path}/${provider}?${params}`);
      const label = escapeHtml(`Continue with ${PROVIDER_LABEL[provider]}`);
      return `<li><a href="${href}">${label}</a></li>`;
    })
    .join("");
  return [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${title}</title>`,
    "<style>",
    "body{margin:0;padding:48px 16px;font:15px/1.5 -apple-system,BlinkMacSystemFont,sans-serif;background:#111;color:#f5f5f5}",
    "main{max-width:360px;margin:0 auto}",
    "h1{margin:0 0 16px;font-size:20px;font-weight:600}",
    "ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}",
    "a{display:block;padding:10px 16px;border-radius:999px;background:#222;color:#f5f5f5;text-decoration:none;text-align:center;font-weight:500}",
    "a:hover{background:#2d2d2d}",
    "</style>",
    "</head>",
    "<body>",
    "<main>",
    `<h1>${title}</h1>`,
    `<ul>${links}</ul>`,
    "</main>",
    "</body>",
    "</html>",
  ].join("");
}

export function chooseProvider(
  providers: readonly AccountProvider[],
  state: string,
  challenge: string,
  serviceOrigin: string,
  path: string,
  title: string,
): Response {
  if (providers.length === 0) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  if (providers.length === 1) {
    const [onlyProvider] = providers;
    const target = new URL(`${path}/${onlyProvider}`, serviceOrigin);
    target.searchParams.set("state", state);
    target.searchParams.set("code_challenge", challenge);
    return new Response(null, {
      status: 302,
      headers: {
        Location: target.href,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      },
    });
  }
  return new Response(renderProviderChooser(providers, state, challenge, path, title), {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}
