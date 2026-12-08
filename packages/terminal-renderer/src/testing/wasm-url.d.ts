// Vite `?url` import (test fixtures resolve the ghostty-vt.wasm URL).
declare module "*?url" {
  const url: string;
  export default url;
}
