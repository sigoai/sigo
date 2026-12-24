/** Grid of the fixed content. */
export const COLS = 24;
export const ROWS = 5;

/** Fixed terminal output: palette and true colors, wide characters, styles. The cursor is hidden. */
export const CONTENT: string = [
  "\x1b[?25l\x1b[31mred \x1b[32mgreen \x1b[34mblue\x1b[0m",
  // Cells 0-3 and 4-7 have exact backgrounds.
  "\x1b[48;2;200;30;60m    \x1b[48;2;30;160;90m    \x1b[0m",
  // Two wide characters fill cells 0-3, so the colored cell is cell 4.
  // oxlint-disable-next-line sigo/ui-copy -- Wide-character test content on a page that never ships.
  "\u4e2d\u6587\x1b[48;2;200;30;60m \x1b[0m \u5bbd\u5b57 abc",
  "\x1b[1mbold\x1b[0m \x1b[3mitalic\x1b[0m \x1b[4munder\x1b[0m",
  "$ ",
].join("\r\n");
