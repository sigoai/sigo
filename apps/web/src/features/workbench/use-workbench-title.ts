import { useLayoutEffect } from "react";

/** Keep the browser title in step with the live workbench and give it back on leaving the page. */
export function useWorkbenchTitle(name: string) {
  useLayoutEffect(() => {
    const previous = document.title;
    document.title = `${name} - Sigo`;
    return () => {
      document.title = previous;
    };
  }, [name]);
}
