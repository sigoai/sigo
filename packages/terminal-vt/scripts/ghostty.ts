import {
  prepareGhosttyZig,
  readGhosttyPin,
  verifyGhosttyPatches,
} from "../src/ghostty-toolchain.ts";

switch (process.argv[2]) {
  case "--prepare-zig":
    console.log(await prepareGhosttyZig(readGhosttyPin()));
    break;
  case "--check-patches":
    await verifyGhosttyPatches(process.argv[3]);
    console.log("Verified Ghostty patches for WebAssembly, iOS, and Android.");
    break;
  default:
    throw new Error("Pass --prepare-zig or --check-patches.");
}
