import { usePageTitle } from "../shell/page-title.ts";

/** Keep the browser title in step with the live workbench. No name sets none. */
export function useWorkbenchTitle(name: string | undefined) {
  usePageTitle(name && `${name} - Sigo`);
}
