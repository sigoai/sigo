// Runs in the isolated reader after styles and fonts settle.
export const EXPLAINER_SEARCH_BRIDGE: string = `
      const match = document.querySelector("meta[name=sigo-search-match]")?.content;
      if (match && self.find?.(match, false, false, true)) {
        const selection = getSelection();
        const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
        if (range && typeof Highlight === "function" && CSS.highlights) {
          CSS.highlights.set("explainer-search", new Highlight(range.cloneRange()));
          const style = new CSSStyleSheet();
          style.replaceSync("::highlight(explainer-search) { background-color: Highlight; color: HighlightText; }");
          document.adoptedStyleSheets = [...document.adoptedStyleSheets, style];
          selection.removeAllRanges();
        }
      }`;
