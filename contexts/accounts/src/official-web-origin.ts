export function officialWebOriginForService(serviceOrigin: string): string | undefined {
  switch (serviceOrigin) {
    case "https://api.sigo.sh":
      return "https://sigo.sh";
    case "https://api.staging.sigo.sh":
      return "https://staging.sigo.sh";
    default:
      return undefined;
  }
}
