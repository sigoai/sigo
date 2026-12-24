// Bidirectional Rust (sigo-channel and sigo-rpc / aws-lc-rs) <-> TypeScript (@sigo/secure-channel and
// @sigo/daemon-protocol) interoperability tests and seeded differential fuzzing harness (SIGO-824).
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  createECDH,
  createHash,
  createPrivateKey,
  randomUUID,
  sign as cryptoSign,
} from "node:crypto";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import {
  createDaemonRpcClient,
  createDaemonRpcServer,
  createProto,
  DaemonRpcError,
  decodeResponseFrame,
  encodeOpenHeader,
  encodeProto,
  HelloRequestSchema,
  HelloResponseSchema,
  isDaemonRpcError,
  StatusCode,
} from "../../packages/daemon-protocol/src/index.ts";
import {
  ChannelKeyRefresh,
  acceptResponder,
  openInitiator,
  openLocalSession,
} from "../../packages/secure-channel/src/index.ts";
import {
  HandshakeState,
  dh,
  exportPoint,
  generateEphemeral,
} from "../../packages/secure-channel/src/noise.ts";

const workspaceRoot = fileURLToPath(new URL("../..", import.meta.url));
const SEED = Number(process.env.SIGO_FUZZ_SEED ?? 0x51600824) >>> 0;
const ITERS = Number(process.env.SIGO_FUZZ_ITERS ?? 24);
const CLEAN_EXIT_DRAIN_MS = 2_000;
const PRIORITIES = ["control", "interactive-terminal", "metadata", "background-terminal", "bulk"];
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;

function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng, min, maxInclusive) {
  return min + Math.floor(rng() * (maxInclusive - min + 1));
}

function randBytes(rng, length) {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) out[i] = Math.floor(rng() * 256);
  return out;
}

function randAscii(rng, minLen, maxLen) {
  const len = randInt(rng, minLen, maxLen);
  let out = "";
  for (let i = 0; i < len; i++) {
    out += String.fromCharCode(randInt(rng, 0x21, 0x7e));
  }
  return out;
}

function toHex(bytes) {
  return Buffer.from(bytes).toString("hex");
}

function fromHex(hex) {
  return new Uint8Array(Buffer.from(hex, "hex"));
}

function b64u(bytes) {
  return Buffer.from(bytes).toString("base64url");
}

function generateP256KeyMaterial(rng) {
  // Valid P-256 scalar in [1, n - 1]. Keep top byte < 0xfe so it is always strictly < n.
  const scalar = randBytes(rng, 32);
  scalar[0] = Math.min(scalar[0] ?? 1, 0x7f);
  scalar[31] = (scalar[31] ?? 0) | 1;
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(Buffer.from(scalar));
  const point = new Uint8Array(ecdh.getPublicKey(undefined, "uncompressed"));
  return { scalar, point };
}

async function importEcdhKeyPair(key) {
  const algorithm = { name: "ECDH", namedCurve: "P-256" };
  const [publicKey, privateKey] = await Promise.all([
    crypto.subtle.importKey("raw", key.point, algorithm, true, []),
    crypto.subtle.importKey(
      "jwk",
      {
        kty: "EC",
        crv: "P-256",
        x: b64u(key.point.subarray(1, 33)),
        y: b64u(key.point.subarray(33, 65)),
        d: b64u(key.scalar),
      },
      algorithm,
      false,
      ["deriveBits"],
    ),
  ]);
  return { publicKey, privateKey };
}

async function createDeviceSigner(key) {
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      x: b64u(key.point.subarray(1, 33)),
      y: b64u(key.point.subarray(33, 65)),
      d: b64u(key.scalar),
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  return {
    publicKey: key.point.slice(),
    async sign(bytes) {
      return new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, bytes),
      );
    },
  };
}

function parseCliOptions(argv) {
  let peerBin = process.env.SIGO_INTEROP_PEER_BIN?.trim() || undefined;
  let cargoPackages = process.env.SIGO_RUST_CARGO_PACKAGES?.trim() || undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--peer-bin") {
      peerBin = argv[++i]?.trim();
    } else if (arg.startsWith("--peer-bin=")) {
      peerBin = arg.slice("--peer-bin=".length).trim();
    } else if (arg === "--cargo-packages") {
      cargoPackages = argv[++i]?.trim();
    } else if (arg.startsWith("--cargo-packages=")) {
      cargoPackages = arg.slice("--cargo-packages=".length).trim();
    } else {
      throw new Error(`Unknown channel-interop argument: ${arg}`);
    }
  }

  return { peerBin, cargoPackages };
}

function buildRustInteropPeer({ peerBin, cargoPackages } = {}) {
  if (peerBin) {
    if (!existsSync(peerBin)) {
      throw new Error(`Prebuilt interop_peer binary not found: ${peerBin}`);
    }
    console.error(`Using prebuilt interop_peer: ${peerBin}`);
    return peerBin;
  }

  let cargoArgs;
  if (cargoPackages === "workspace") {
    // Match `cargo test --workspace` dev-dependency unification so CI reuses the already-compiled
    // aws-lc-sys / tokio / sigo-channel artifacts with zero dependency recompilation.
    cargoArgs = ["build", "--locked", "--workspace", "--tests", "--example", "interop_peer"];
  } else if (cargoPackages) {
    const crates = cargoPackages
      .split(",")
      .map((crate) => crate.trim())
      .filter(Boolean);
    if (crates.length === 0) {
      throw new Error("SIGO_RUST_CARGO_PACKAGES / --cargo-packages must list at least one crate.");
    }
    cargoArgs = [
      "build",
      "--locked",
      ...crates.flatMap((crate) => ["-p", crate]),
      "--tests",
      "--example",
      "interop_peer",
    ];
  } else {
    cargoArgs = ["build", "--locked", "--example", "interop_peer", "-p", "sigo-rpc"];
  }

  console.error(`$ cargo ${cargoArgs.join(" ")}`);
  execFileSync("cargo", cargoArgs, {
    cwd: workspaceRoot,
    stdio: "inherit",
  });
  const ext = process.platform === "win32" ? ".exe" : "";
  return join(workspaceRoot, "target", "debug", "examples", `interop_peer${ext}`);
}

/**
 * Spawns the Rust `interop_peer` binary and adapts its 4-byte BE length-prefixed stdin/stdout
 * pipe into a TypeScript `@sigo/secure-channel` `Carrier`.
 */
function spawnRustPeerCarrier(binPath, config, hooks = {}) {
  // Pass large fuzzing configs via a temp file so Linux argv limits (MAX_ARG_STRLEN=128 KiB) never trigger E2BIG.
  const configPath = join(tmpdir(), `sigo-channel-interop-${process.pid}-${randomUUID()}.json`);
  writeFileSync(configPath, JSON.stringify(config), "utf8");
  const removeConfigFile = () => {
    rmSync(configPath, { force: true });
  };
  const child = spawn(binPath, ["--config-file", configPath], {
    cwd: workspaceRoot,
    stdio: ["pipe", "pipe", "pipe"],
  });
  child.once("error", removeConfigFile);

  let stderrText = "";
  child.stderr.on("data", (chunk) => {
    stderrText += chunk.toString("utf8");
  });

  let onMessageListener;
  let onCloseListener;
  let closed = false;
  let buffer = Buffer.alloc(0);
  let sentCount = 0;
  let recvCount = 0;

  const exitPromise = new Promise((resolve) => {
    child.on("close", (code, signal) => {
      removeConfigFile();
      const reason = new Error(
        `Rust peer exited (code=${code}, signal=${signal}): ${stderrText.trim()}`,
      );
      // Closing drops the frames that the TypeScript side has not decrypted yet, so a clean exit leaves time to read them.
      if (code === 0) setTimeout(close, CLEAN_EXIT_DRAIN_MS, reason);
      else close(reason);
      resolve({ code, signal, stderr: stderrText.trim() });
    });
  });

  function close(reason) {
    if (closed) return;
    closed = true;
    const err = reason instanceof Error ? reason : new Error(String(reason ?? "Carrier closed."));
    try {
      child.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
    onCloseListener?.(err);
  }

  child.stdout.on("data", (chunk) => {
    if (closed) return;
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const len = buffer.readUInt32BE(0);
      if (len === 0 || len > 65536) {
        close(new Error(`Invalid frame length from Rust peer: ${len}`));
        return;
      }
      if (buffer.length < 4 + len) break;
      let frame = new Uint8Array(buffer.subarray(4, 4 + len));
      buffer = buffer.subarray(4 + len);
      const idx = recvCount++;
      if (hooks.onIncoming) {
        frame = hooks.onIncoming(idx, frame);
        if (!frame) continue;
      }
      onMessageListener?.(frame);
    }
  });

  child.stdin.on("error", () => {
    // Expected when adversarial tests cause the Rust peer to close early.
  });

  const carrier = {
    maxFrameSize: 65536,
    async open() {
      if (closed) throw new Error("Carrier closed before open.");
    },
    async writable() {
      if (closed) throw new Error("Carrier closed.");
    },
    async send(bytes) {
      if (closed) throw new Error("Carrier closed.");
      const idx = sentCount++;
      let out = bytes;
      if (hooks.onOutgoing) {
        out = hooks.onOutgoing(idx, bytes);
        if (!out) return;
      }
      const header = Buffer.allocUnsafe(4);
      header.writeUInt32BE(out.length, 0);
      if (!child.stdin.destroyed) {
        child.stdin.write(header);
        child.stdin.write(out);
      }
    },
    onMessage(listener) {
      onMessageListener = listener;
      return () => {
        onMessageListener = undefined;
      };
    },
    onClose(listener) {
      onCloseListener = listener;
      return () => {
        onCloseListener = undefined;
      };
    },
    close,
  };

  return {
    carrier,
    child,
    exitPromise,
    sendRawFrame(frame) {
      const header = Buffer.allocUnsafe(4);
      header.writeUInt32BE(frame.length, 0);
      child.stdin.write(header);
      child.stdin.write(frame);
    },
  };
}

function generateFuzzWorkload(rng, iter) {
  const environmentId = randAscii(rng, 1, Math.min(64, 1 + (iter % 16) * 4));
  const rekeyAfterFrames = randInt(rng, 1, 8);
  const certifiedKeyPreface = rng() < 0.5;
  const hasEarly = rng() < 0.6;
  const earlyOperation = hasEarly ? randAscii(rng, 1, 32) : null;
  const earlyPayload = hasEarly ? randBytes(rng, randInt(rng, 0, 256)) : null;
  const earlyReply =
    hasEarly && rng() < 0.7 ? randBytes(rng, randInt(rng, 0, 512)) : new Uint8Array();

  const streamCount = randInt(rng, 1, 5);
  const actions = [];
  for (let s = 0; s < streamCount; s++) {
    const priority = PRIORITIES[randInt(rng, 0, PRIORITIES.length - 1)];
    const isTerminal = priority === "interactive-terminal" || priority === "background-terminal";
    const compressible = !isTerminal && rng() < 0.5;
    const isResetByPeer = rng() < 0.15;
    const isResetLocal = !isResetByPeer && rng() < 0.12;
    const metadata = isResetByPeer
      ? new TextEncoder().encode("reset-after-first")
      : randBytes(rng, randInt(rng, 0, 128));

    const msgCount = isResetByPeer || isResetLocal ? 1 : randInt(rng, 1, 3);
    const messages = [];
    for (let m = 0; m < msgCount; m++) {
      const roll = rng();
      let payload;
      if (roll < 0.15) {
        payload = new Uint8Array(0);
      } else if (roll < 0.4) {
        payload = randBytes(rng, randInt(rng, 1, 128));
      } else if (roll < 0.65) {
        // Compressible repeated text above 1024 B threshold.
        const chunk = new TextEncoder().encode(`sigo-fuzz-iter-${iter}-stream-${s}-msg-${m}\n`);
        const reps = randInt(rng, 40, 200);
        payload = new Uint8Array(chunk.length * reps);
        for (let r = 0; r < reps; r++) payload.set(chunk, r * chunk.length);
      } else if (roll < 0.88) {
        // Incompressible random bytes crossing 16 KiB quantum.
        payload = randBytes(rng, randInt(rng, 1024, 24 * 1024));
      } else {
        // Large payload crossing 128 KiB partial-credit threshold!
        payload = randBytes(rng, 140 * 1024 + randInt(rng, 0, 8 * 1024));
      }
      messages.push(payload);
    }

    actions.push({
      kind: isResetByPeer ? "reset_by_peer" : isResetLocal ? "reset_local" : "echo",
      priority,
      compressible,
      metadataHex: toHex(metadata),
      messagesHex: messages.map(toHex),
    });
  }

  const pushCount = rng() < 0.5 ? randInt(rng, 1, 2) : 0;
  const serverPushes = [];
  for (let p = 0; p < pushCount; p++) {
    const priority = rng() < 0.5 ? "metadata" : "control";
    serverPushes.push({
      priority,
      compressible: rng() < 0.4,
      metadataHex: toHex(randBytes(rng, randInt(rng, 0, 64))),
      messagesHex: [toHex(randBytes(rng, randInt(rng, 1, 4096)))],
    });
  }

  return {
    environmentId,
    rekeyAfterFrames,
    certifiedKeyPreface,
    earlyOperation,
    earlyPayloadHex: earlyPayload ? toHex(earlyPayload) : null,
    earlyReplyHex: toHex(earlyReply),
    actions,
    serverPushes,
  };
}

async function runRustInitiatorVsTsResponder(binPath, rng, iter) {
  const staticKey = generateP256KeyMaterial(rng);
  const deviceKey = generateP256KeyMaterial(rng);
  const ecdh = await importEcdhKeyPair(staticKey);
  const workload = generateFuzzWorkload(rng, iter);

  const rustConfig = {
    role: "initiator",
    mode: "noise",
    environmentId: workload.environmentId,
    responderStaticPoint: toHex(staticKey.point),
    deviceScalar: toHex(deviceKey.scalar),
    rekeyAfterFrames: workload.rekeyAfterFrames,
    certifiedKeyPreface: workload.certifiedKeyPreface,
    earlyOperation: workload.earlyOperation,
    earlyPayloadHex: workload.earlyPayloadHex,
    expectedReplyHex: workload.earlyReplyHex,
    actions: workload.actions,
    serverPushes: workload.serverPushes,
  };

  const { carrier, exitPromise } = spawnRustPeerCarrier(binPath, rustConfig);
  const environmentKey = {
    environmentId: workload.environmentId,
    publicKey: ecdh.publicKey,
    privateKey: ecdh.privateKey,
  };

  const earlyOperations = new Map();
  if (workload.earlyOperation) {
    const replyBytes = fromHex(workload.earlyReplyHex);
    earlyOperations.set(workload.earlyOperation, (req) => {
      if (!req.replayable) throw new Error("early request must be replayable");
      if (toHex(req.payload) !== workload.earlyPayloadHex) {
        throw new Error("early payload mismatch on TS responder");
      }
      return replyBytes.length > 0 ? replyBytes : undefined;
    });
  }

  const keySelection = workload.certifiedKeyPreface
    ? {
        selectEnvironmentKey: (selector) =>
          toHex(selector) === toHex(staticKey.point)
            ? { environmentKey }
            : { certificate: new TextEncoder().encode('{"replacement":true}') },
      }
    : { environmentKey };

  const session = await acceptResponder(carrier, {
    ...keySelection,
    rekeyAfterFrames: workload.rekeyAfterFrames,
    verifyDevice: (pub) => (toHex(pub) === toHex(deviceKey.point) ? "trusted" : "reject"),
    earlyOperations,
  });

  // Open server-initiated even streams immediately after Flight 2.
  const pushPromises = workload.serverPushes.map(async (push) => {
    const stream = session.openStream({
      priority: push.priority,
      compressible: push.compressible,
      metadata: fromHex(push.metadataHex),
    });
    for (const msgHex of push.messagesHex) {
      await stream.send(fromHex(msgHex));
    }
    stream.close();
    for await (const _ of stream.messages) {
      // Wait for initiator close.
    }
  });

  await session.authenticated;

  session.onStream((stream) => {
    void (async () => {
      const metaText = new TextDecoder().decode(stream.options.metadata ?? new Uint8Array());
      if (metaText.startsWith("reset-after-first")) {
        const it = stream.messages[Symbol.asyncIterator]();
        await it.next();
        stream.reset();
        return;
      }
      try {
        for await (const msg of stream.messages) {
          await stream.send(msg);
        }
        stream.close();
      } catch {
        // Expected on local initiator reset.
      }
    })();
  });

  await Promise.all(pushPromises);
  const exit = await exitPromise;
  if (exit.code !== 0) {
    throw new Error(`Rust initiator <-> TS responder iter ${iter} failed: ${exit.stderr}`);
  }
}

async function runTsInitiatorVsRustResponder(binPath, rng, iter) {
  const staticKey = generateP256KeyMaterial(rng);
  const deviceKey = generateP256KeyMaterial(rng);
  const ecdh = await importEcdhKeyPair(staticKey);
  const signer = await createDeviceSigner(deviceKey);
  const workload = generateFuzzWorkload(rng, iter);

  const rustConfig = {
    role: "responder",
    mode: "noise",
    environmentId: workload.environmentId,
    responderStaticScalar: toHex(staticKey.scalar),
    rekeyAfterFrames: workload.rekeyAfterFrames,
    certifiedKeyPreface: workload.certifiedKeyPreface,
    earlyOperation: workload.earlyOperation,
    earlyReplyHex: workload.earlyReplyHex,
    admission: "trusted",
    serverPushes: workload.serverPushes,
  };

  const { carrier, exitPromise } = spawnRustPeerCarrier(binPath, rustConfig);

  const session = await openInitiator(carrier, {
    environmentKey: {
      environmentId: workload.environmentId,
      publicKey: ecdh.publicKey,
    },
    device: signer,
    rekeyAfterFrames: workload.rekeyAfterFrames,
    ...(workload.certifiedKeyPreface && { requestCertificateRefresh: true }),
    ...(workload.earlyOperation && {
      earlyData: {
        operation: workload.earlyOperation,
        payload: fromHex(workload.earlyPayloadHex),
      },
    }),
  });

  if (toHex(session.reply) !== workload.earlyReplyHex) {
    throw new Error(
      `TS initiator reply mismatch iter ${iter}: expected ${workload.earlyReplyHex}, got ${toHex(session.reply)}`,
    );
  }

  // Receive server-initiated even streams.
  const incomingPushes = [];
  let pushResolve;
  const pushWait = new Promise((resolve) => {
    pushResolve = resolve;
  });
  if (workload.serverPushes.length === 0) pushResolve();

  session.onStream((stream) => {
    incomingPushes.push(stream);
    if (incomingPushes.length === workload.serverPushes.length) pushResolve();
  });

  const actionPromises = workload.actions.map(async (action, idx) => {
    const stream = session.openStream({
      priority: action.priority,
      compressible: action.compressible,
      metadata: fromHex(action.metadataHex),
    });
    if (stream.id % 2 !== 1) throw new Error(`Expected odd stream ID, got ${stream.id}`);

    if (action.kind === "echo") {
      const expected = action.messagesHex.map(fromHex);
      const writer = (async () => {
        for (const msg of expected) await stream.send(msg);
        stream.close();
      })();
      const received = [];
      for await (const msg of stream.messages) received.push(msg);
      await writer;
      if (received.length !== expected.length) {
        throw new Error(
          `iter ${iter} action ${idx}: count ${received.length} != ${expected.length}`,
        );
      }
      for (let i = 0; i < expected.length; i++) {
        if (toHex(received[i]) !== toHex(expected[i])) {
          throw new Error(`iter ${iter} action ${idx} msg ${i}: echo bytes differ`);
        }
      }
      await stream.finished;
    } else if (action.kind === "reset_by_peer") {
      await stream.send(fromHex(action.messagesHex[0])).catch(() => {});
      let failed = false;
      try {
        for await (const _ of stream.messages) {
          // Wait for reset.
        }
      } catch {
        failed = true;
      }
      if (!failed) throw new Error(`iter ${iter} action ${idx}: expected peer reset`);
      await stream.finished;
    } else if (action.kind === "reset_local") {
      await stream.send(fromHex(action.messagesHex[0])).catch(() => {});
      stream.reset();
      await stream.finished;
    }
  });

  await Promise.all(actionPromises);
  await pushWait;

  for (let p = 0; p < workload.serverPushes.length; p++) {
    const stream = incomingPushes[p];
    const spec = workload.serverPushes[p];
    if (stream.id % 2 !== 0) throw new Error(`Expected even server push ID, got ${stream.id}`);
    if (toHex(stream.options.metadata ?? new Uint8Array()) !== spec.metadataHex) {
      throw new Error(`Server push #${p} metadata mismatch`);
    }
    const received = [];
    for await (const msg of stream.messages) received.push(msg);
    if (received.length !== spec.messagesHex.length) {
      throw new Error(`Server push #${p} message count mismatch`);
    }
    for (let i = 0; i < spec.messagesHex.length; i++) {
      if (toHex(received[i]) !== spec.messagesHex[i]) {
        throw new Error(`Server push #${p} payload mismatch`);
      }
    }
    stream.close();
  }

  session.close();
  const exit = await exitPromise;
  if (exit.code !== 0) {
    throw new Error(`TS initiator <-> Rust responder iter ${iter} failed: ${exit.stderr}`);
  }
}

async function runCertificateRefreshBothDirections(binPath, rng) {
  const staticKey = generateP256KeyMaterial(rng);
  const wrongKey = generateP256KeyMaterial(rng);
  const deviceKey = generateP256KeyMaterial(rng);
  const certBytes = new TextEncoder().encode('{"cert":"rotated-v2"}');

  // Direction 1: TS initiator <-> Rust responder returns 0x02 replacement cert.
  {
    const wrongEcdh = await importEcdhKeyPair(wrongKey);
    const signer = await createDeviceSigner(deviceKey);
    const { carrier, exitPromise } = spawnRustPeerCarrier(binPath, {
      role: "responder",
      mode: "noise",
      environmentId: "refresh-env",
      responderStaticScalar: toHex(staticKey.scalar),
      certifiedKeyPreface: true,
      forceRefreshCertHex: toHex(certBytes),
      expectError: "channel_key_refresh",
    });
    let refreshed = null;
    try {
      await openInitiator(carrier, {
        environmentKey: { environmentId: "refresh-env", publicKey: wrongEcdh.publicKey },
        device: signer,
        requestCertificateRefresh: true,
      });
    } catch (err) {
      if (err instanceof ChannelKeyRefresh) refreshed = err.certificate;
      else throw err;
    }
    if (!refreshed || toHex(refreshed) !== toHex(certBytes)) {
      throw new Error(
        "TS initiator did not receive expected ChannelKeyRefresh from Rust responder",
      );
    }
    carrier.close();
    const exit = await exitPromise;
    if (exit.code !== 0) throw new Error(`Rust responder refresh failed: ${exit.stderr}`);
  }

  // Direction 2: Rust initiator <-> TS responder returns 0x02 replacement cert.
  {
    const { carrier, exitPromise } = spawnRustPeerCarrier(binPath, {
      role: "initiator",
      mode: "noise",
      environmentId: "refresh-env",
      responderStaticPoint: toHex(wrongKey.point),
      deviceScalar: toHex(deviceKey.scalar),
      certifiedKeyPreface: true,
      expectError: "channel_key_refresh",
    });
    const respPromise = acceptResponder(carrier, {
      selectEnvironmentKey: () => ({ certificate: certBytes }),
      verifyDevice: () => "trusted",
    }).catch(() => {});
    const exit = await exitPromise;
    await respPromise;
    if (exit.code !== 0) throw new Error(`Rust initiator refresh failed: ${exit.stderr}`);
  }
}

async function runHighSRejectionAgainstRustResponder(binPath, rng) {
  const staticKey = generateP256KeyMaterial(rng);
  const deviceKey = generateP256KeyMaterial(rng);
  const ecdh = await importEcdhKeyPair(staticKey);

  // Construct a cryptographically valid Flight 1 with a HIGH-S ECDSA P-256 signature.
  const state = await HandshakeState.create("high-s-interop", staticKey.point);
  const ephemeral = await generateEphemeral();
  const ephPoint = await exportPoint(ephemeral.publicKey);
  await state.mixHash(ephPoint);
  await state.mixKey(await dh(ephemeral.privateKey, ecdh.publicKey));

  const intent = Uint8Array.of(0);
  const sigInput = state.signatureInput(deviceKey.point, intent);
  const privKeyObj = createPrivateKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: b64u(deviceKey.point.subarray(1, 33)),
      y: b64u(deviceKey.point.subarray(33, 65)),
      d: b64u(deviceKey.scalar),
    },
    format: "jwk",
  });
  const sig = new Uint8Array(
    cryptoSign("sha256", Buffer.from(sigInput), { key: privKeyObj, dsaEncoding: "ieee-p1363" }),
  );
  const s = BigInt(`0x${toHex(sig.subarray(32, 64))}`);
  const halfOrder = P256_ORDER >> 1n;
  const highSVal = s <= halfOrder ? P256_ORDER - s : s;
  const highSBytes = fromHex(highSVal.toString(16).padStart(64, "0"));
  const highSSig = new Uint8Array(64);
  highSSig.set(sig.subarray(0, 32), 0);
  highSSig.set(highSBytes, 32);

  const plaintext = new Uint8Array(65 + 64 + 1);
  plaintext.set(deviceKey.point, 0);
  plaintext.set(highSSig, 65);
  plaintext.set(intent, 129);
  const encrypted = await state.encryptAndHash(plaintext);
  const flight1 = new Uint8Array(65 + encrypted.length);
  flight1.set(ephPoint, 0);
  flight1.set(encrypted, 65);

  const peer = spawnRustPeerCarrier(binPath, {
    role: "responder",
    mode: "noise",
    environmentId: "high-s-interop",
    responderStaticScalar: toHex(staticKey.scalar),
    expectError: "invalid_device_proof",
  });
  peer.sendRawFrame(flight1);
  const exit = await peer.exitPromise;
  if (exit.code !== 0) {
    throw new Error(`Rust responder failed to reject high-S Flight 1: ${exit.stderr}`);
  }
}

async function runAdversarialMalformedFuzzing(binPath, rng) {
  // 1. Mutate frames in TS initiator -> Rust responder across handshake & transport.
  const staticKey = generateP256KeyMaterial(rng);
  const deviceKey = generateP256KeyMaterial(rng);
  const ecdh = await importEcdhKeyPair(staticKey);
  const signer = await createDeviceSigner(deviceKey);

  // Tampered Flight 1 tag -> Rust responder must fail with decrypt_failed.
  {
    const { carrier, exitPromise } = spawnRustPeerCarrier(
      binPath,
      {
        role: "responder",
        mode: "noise",
        environmentId: "adv-env",
        responderStaticScalar: toHex(staticKey.scalar),
        expectError: "decrypt_failed",
      },
      {
        onOutgoing(idx, frame) {
          if (idx !== 0) return frame;
          const bad = frame.slice();
          bad[bad.length - 1] ^= 0xff;
          return bad;
        },
      },
    );
    await openInitiator(carrier, {
      environmentKey: { environmentId: "adv-env", publicKey: ecdh.publicKey },
      device: signer,
    }).catch(() => {});
    const exit = await exitPromise;
    if (exit.code !== 0) throw new Error(`Adversarial Flight 1 tamper failed: ${exit.stderr}`);
  }

  // Tampered Flight 2 tag -> Rust initiator must fail with decrypt_failed.
  {
    const { carrier, exitPromise } = spawnRustPeerCarrier(
      binPath,
      {
        role: "initiator",
        mode: "noise",
        environmentId: "adv-env",
        responderStaticPoint: toHex(staticKey.point),
        deviceScalar: toHex(deviceKey.scalar),
        expectError: "decrypt_failed",
      },
      {
        onOutgoing(idx, frame) {
          if (idx !== 0) return frame;
          const bad = frame.slice();
          bad[bad.length - 1] ^= 0x01;
          return bad;
        },
      },
    );
    await acceptResponder(carrier, {
      environmentKey: {
        environmentId: "adv-env",
        publicKey: ecdh.publicKey,
        privateKey: ecdh.privateKey,
      },
      verifyDevice: () => "trusted",
    }).catch(() => {});
    const exit = await exitPromise;
    if (exit.code !== 0) throw new Error(`Adversarial Flight 2 tamper failed: ${exit.stderr}`);
  }

  // Random malformed local mux frames -> BOTH Rust responder AND TS responder must fail closed.
  const malformedMux = [
    { name: "short", frame: fromHex("11000000"), expected: "invalid_frame" },
    { name: "bad-type", frame: fromHex("1900000001"), expected: "invalid_frame" },
    { name: "zero-id", frame: fromHex("10000000000200"), expected: "invalid_stream_id" },
    { name: "term-comp", frame: fromHex("10000000010101"), expected: "invalid_open" },
    { name: "bg-term-comp", frame: fromHex("10000000010301"), expected: "invalid_open" },
    {
      name: "unopened",
      frame: fromHex("110000000503000000010000000141"),
      expected: "unopened_stream",
    },
  ];
  for (const item of malformedMux) {
    const peer = spawnRustPeerCarrier(binPath, {
      role: "responder",
      mode: "local",
      expectError: item.expected,
    });
    peer.sendRawFrame(item.frame);
    const exit = await peer.exitPromise;
    if (exit.code !== 0) {
      throw new Error(`Adversarial local mux \`${item.name}\` failed: ${exit.stderr}`);
    }
  }
}

// The payloads reuse EnvironmentService messages, which interop_peer.rs mirrors with prost.
const rpcMethod = (name, methodKind) => ({
  methodKind,
  path: `/sigo.interop.v1.Test/${name}`,
  input: HelloRequestSchema,
  output: HelloResponseSchema,
});
const RPC_ECHO = rpcMethod("Echo", "unary");
const RPC_FAIL = rpcMethod("Fail", "unary");
const RPC_HANG = rpcMethod("Hang", "unary");
const RPC_STREAM = rpcMethod("Stream", "server_streaming");
const RPC_PUSH = rpcMethod("Push", "server_streaming");

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected the RPC call to fail.");
}

/**
 * Sends one request on a raw stream and returns every response frame. The TypeScript client fills in
 * the trace ID and enforces the deadline locally, so it cannot show what the Rust server does.
 */
async function rawUnaryFrames(session, method, header) {
  const stream = session.openStream({
    priority: "control",
    metadata: encodeOpenHeader({ method: method.path, deadlineMs: 0, traceId: "", ...header }),
  });
  await stream.send(encodeProto(method.input, createProto(method.input, {})));
  stream.close();
  const frames = [];
  for await (const raw of stream.messages) frames.push(decodeResponseFrame(method.output, raw));
  return frames;
}

async function runRpcInteropBothDirections(binPath, rng) {
  const staticKey = generateP256KeyMaterial(rng);
  const deviceKey = generateP256KeyMaterial(rng);
  const ecdh = await importEcdhKeyPair(staticKey);
  const signer = await createDeviceSigner(deviceKey);

  // Direction 1: TS RPC client <-> Rust RpcServer over Noise NK.
  {
    const { carrier, exitPromise } = spawnRustPeerCarrier(binPath, {
      role: "responder",
      mode: "noise",
      environmentId: "rpc-interop",
      responderStaticScalar: toHex(staticKey.scalar),
      rpcMode: true,
    });
    const session = await openInitiator(carrier, {
      environmentKey: { environmentId: "rpc-interop", publicKey: ecdh.publicKey },
      device: signer,
    });
    const client = createDaemonRpcClient(session);
    const pushed = new Promise((resolve, reject) => {
      client.onServerStream(RPC_PUSH, async (messages, { streamId, header }) => {
        try {
          const replies = [];
          for await (const message of messages) replies.push(message.appVersion);
          resolve({ streamId, traceId: header.traceId, replies });
        } catch (error) {
          reject(error);
        }
      });
    });

    // Rust replies with the OpenHeader.trace_id it received.
    const echo = await client.unary(
      RPC_ECHO,
      { appVersion: "hello-rust" },
      { deadlineMs: 5000, traceId: "ts-trace" },
    );
    assert.equal(echo.appVersion, "hello-rust");
    assert.deepEqual(echo.features, ["ts-trace"]);
    const generated = await client.unary(RPC_ECHO, { appVersion: "default-trace" });
    assert.match(generated.features[0] ?? "", /^[0-9a-f]{16}$/u);

    // Without a trace ID on the wire, the Rust router generates one in the same format.
    const [untraced] = await rawUnaryFrames(session, RPC_ECHO, {});
    assert.equal(untraced.kind, "message");
    assert.match(untraced.value.features[0] ?? "", /^[0-9a-f]{16}$/u);

    // Hard deadline enforced by the Rust server: one trailer and no response message.
    const expired = await rawUnaryFrames(session, RPC_HANG, { deadlineMs: 100 });
    assert.equal(expired.length, 1);
    assert.equal(expired[0].kind, "trailer");
    assert.equal(expired[0].trailer.status, StatusCode.DEADLINE_EXCEEDED);

    const failure = await rejection(client.unary(RPC_FAIL, {}));
    assert.ok(isDaemonRpcError(failure), String(failure));
    assert.equal(failure.status, StatusCode.PERMISSION_DENIED);
    assert.equal(failure.domainCode, "approval_required");
    assert.equal(failure.rpcMessage, "Approval needed.");
    assert.deepEqual(failure.details, { reason: "policy" });

    const chunks = [];
    for await (const reply of client.serverStream(RPC_STREAM, { appVersion: "ok" })) {
      chunks.push([reply.protocolVersion, reply.appVersion]);
    }
    assert.deepEqual(chunks, [
      [0, "ok"],
      [1, "ok"],
      [2, "ok"],
    ]);

    assert.deepEqual(await pushed, {
      streamId: 2,
      traceId: "push-trace",
      replies: ["early-push-payload"],
    });

    client.dispose();
    session.close();
    const exit = await exitPromise;
    if (exit.code !== 0) throw new Error(`TS client <-> Rust RpcServer failed: ${exit.stderr}`);
  }

  // Direction 2: Rust RpcClient <-> TS RPC server over Noise NK.
  {
    const { carrier, exitPromise } = spawnRustPeerCarrier(binPath, {
      role: "initiator",
      mode: "noise",
      environmentId: "rpc-interop",
      responderStaticPoint: toHex(staticKey.point),
      deviceScalar: toHex(deviceKey.scalar),
      rpcMode: true,
    });
    const session = await acceptResponder(carrier, {
      environmentKey: {
        environmentId: "rpc-interop",
        publicKey: ecdh.publicKey,
        privateKey: ecdh.privateKey,
      },
      verifyDevice: () => "trusted",
    });

    await session.authenticated;
    const server = createDaemonRpcServer(session);
    const echoTraces = [];
    let hangSignal;
    server.handleUnary(RPC_ECHO, (request, { traceId }) => {
      echoTraces.push(traceId);
      return { appVersion: request.appVersion, features: [traceId] };
    });
    server.handleUnary(RPC_FAIL, () => {
      throw new DaemonRpcError(
        StatusCode.PERMISSION_DENIED,
        "approval_required",
        "Approval needed.",
        { reason: "policy" },
      );
    });
    server.handleUnary(RPC_HANG, (_request, { signal }) => {
      hangSignal = signal;
      return new Promise(() => {});
    });
    server.handleServerStream(RPC_STREAM, function* (request) {
      for (let i = 0; i < 3; i++) yield { protocolVersion: i, appVersion: request.appVersion };
    });

    const push = server.openServerStream(RPC_PUSH, { traceId: "push-trace" });
    assert.equal(push.streamId, 2);
    await push.send({ appVersion: "early-push-payload" });
    await push.close();

    const exit = await exitPromise;
    if (exit.code !== 0) throw new Error(`Rust RpcClient <-> TS RPC server failed: ${exit.stderr}`);
    assert.equal(echoTraces.length, 2);
    assert.equal(echoTraces[0], "rust-trace");
    assert.match(echoTraces[1], /^[0-9a-f]{16}$/u);
    assert.ok(hangSignal?.aborted, "The TS server did not abort the expired handler.");
    assert.equal(hangSignal.reason.status, StatusCode.DEADLINE_EXCEEDED);
  }
}

async function runLocalPlaintextMuxInterop(binPath, rng) {
  // Verify plaintext local mux interop in BOTH directions (no Noise).
  const payload = randBytes(rng, 20_000);
  const { carrier, exitPromise } = spawnRustPeerCarrier(binPath, {
    role: "responder",
    mode: "local",
  });
  const session = await openLocalSession(carrier, "initiator");
  const s = session.openStream({
    priority: "bulk",
    compressible: true,
    metadata: new TextEncoder().encode("local-echo"),
  });
  await s.send(payload);
  s.close();
  let echoed;
  for await (const msg of s.messages) echoed = msg;
  if (!echoed || toHex(echoed) !== toHex(payload)) {
    throw new Error("Local plaintext mux interop payload mismatch");
  }
  session.close();
  const exit = await exitPromise;
  if (exit.code !== 0) throw new Error(`Local plaintext mux interop failed: ${exit.stderr}`);
}

async function main() {
  const start = performance.now();
  const options = parseCliOptions(process.argv.slice(2));
  const binPath = buildRustInteropPeer(options);
  const rng = mulberry32(SEED);

  console.error(
    `Running bidirectional Rust <-> TS Secure channel differential fuzzing (seed=0x${SEED.toString(16)}, iters=${ITERS} per direction)...`,
  );

  for (let iter = 0; iter < ITERS; iter++) {
    await runRustInitiatorVsTsResponder(binPath, rng, iter);
    await runTsInitiatorVsRustResponder(binPath, rng, iter);
  }

  await runCertificateRefreshBothDirections(binPath, rng);
  await runHighSRejectionAgainstRustResponder(binPath, rng);
  await runAdversarialMalformedFuzzing(binPath, rng);
  await runRpcInteropBothDirections(binPath, rng);
  await runLocalPlaintextMuxInterop(binPath, rng);

  const elapsedMs = Math.round(performance.now() - start);
  const digest = createHash("sha256").update(`${SEED}:${ITERS}`).digest("hex").slice(0, 12);
  console.error(
    `PASS: ${ITERS * 2} bidirectional Noise+mux fuzz sessions + certificate refresh + high-S rejection + adversarial malformed frames + bidirectional ADR-0072 RPC + local plaintext mux (${elapsedMs} ms, run=${digest})`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
