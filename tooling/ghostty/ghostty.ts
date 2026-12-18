import {
  buildNativeLibVt,
  prepareGhosttyZig,
  readGhosttyPin,
  verifyGhosttyPatches,
} from "./toolchain.ts";

function readFlag(args: readonly string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value.`);
  }
  return value;
}

const args = process.argv.slice(2);
switch (args[0]) {
  case "--prepare-zig":
    console.log(await prepareGhosttyZig(readGhosttyPin()));
    break;
  case "--check-patches":
    await verifyGhosttyPatches(args[1]);
    console.log("Verified Ghostty patches for WebAssembly, iOS, Android, and macOS.");
    break;
  case "--build-native": {
    const targetTriple = readFlag(args, "--target");
    const libDir = await buildNativeLibVt(targetTriple ? { targetTriple } : {});
    console.log(libDir);
    break;
  }
  default:
    throw new Error(
      "Pass --prepare-zig, --check-patches [root], or --build-native [--target <triple>].",
    );
}
