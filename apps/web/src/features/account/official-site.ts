// Shared by the static entry and the browser Account client.
export function officialApiOrigin(web: string | undefined) {
  switch (web) {
    case "https://sigo.sh":
      return "https://api.sigo.sh";
    case "https://staging.sigo.sh":
      return "https://api.staging.sigo.sh";
    default:
      return undefined;
  }
}

export function tokenKey(service: URL) {
  return "sigo-account:" + service.origin;
}
