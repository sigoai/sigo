# Cloud Computer runtime image

The image runs the same signed Linux x64 Sigo executable as the standalone CLI. The build authenticates the selected version's manifest with the release public key and verifies the executable's digest before running it. Sigo installs the exact verified bytes into `/home/sigo/.sigo-host/runtime/versions/<version>/sigo`. The systemd unit launches `sigo daemon run` through a symlink to the selected runtime, which resolves the active immutable version once per supervisor start.

Build from the repository root with Rust (`sigo-release`) available. Create a separate build input directory containing `manifest.json` and `sigo-<version>-linux-x64.tar.gz` from the same version of the official CLI feed. Also include the `hc` executable from an authenticated herdr-core Linux x86_64 release and its SHA-256 digest. Supply the pinned Sigo release public key and the exact release version from the release process.

```sh
./target/release/sigo-release verify \
  --manifest "$release_inputs/manifest.json" \
  --public-key "$release_public_key" \
  --archive "linux-x64=$release_inputs/sigo-$release_version-linux-x64.tar.gz"
docker buildx build --load --platform linux/amd64 \
  --build-context "release=$release_inputs" \
  --build-arg "SIGO_RUNTIME_RELEASE_VERSION=$release_version" \
  --build-arg "SIGO_RUNTIME_PUBLIC_KEY=$release_public_key" \
  --build-arg "SIGO_HC_SHA256=$hc_sha256" \
  --tag "sigo-cloud:$release_version" apps/server/cloud-image
```

Boot the image with systemd as PID 1 and a writable delegated cgroup hierarchy. Provision or restore the Computer's Account link and Environment identity, the core's XDG directories under `/var/lib/sigo`, and its checkout data under `/workspace`. Preserve the Computer's machine ID across replacement images when restoring core state. Exclude `/var/lib/sigo/boot-ready` from the backup. Publish the marker with an atomic rename after all restored files are in place. The enabled service uses a marker present at boot, and an enabled systemd path unit reacts when the marker arrives after boot. This lets systemd wait for the complete restore even if the provider starts the container first.

Both services run as UID and GID 10001. The Host daemon reads its state from `/var/lib/sigo/host`, connects to `/run/sigo/core.sock`, and reports signed Cloud heartbeats through the restored Account link. Supply a custom `SIGO_SERVICE_ORIGIN` at container start when the Account link uses a custom Service.

The Cloud lifecycle controller retains ownership of backups, restore, and metering. The image expects the deployment's storage adapter to supply that state and uses the existing Host daemon shutdown path. The image build takes only public release information and executables. Provision an Account link at runtime so its identity and credentials remain outside image layers.

## Hosted provider integration

The checked-in Service configuration binds the Cloud environment controller. Selecting and scheduling the runtime image requires a hosted container binding. Confirm that the provider can run systemd as PID 1 with a writable delegated cgroup hierarchy before selecting this image in a hosted environment.

The storage adapter must provision the initial Account link and Environment identity privately. On wake it must restore the enrolled Computer's directories from the opaque DirectoryBackup handle and publish `boot-ready` only after the restore is complete. Follow [ADR-0030](../../../docs/adr/0030-container-unified-bot-runtime-and-zero-knowledge-cloud-environments.md) for the Sandbox DirectoryBackup and R2 lifecycle. The Service coordinates handles and runtime state. The provisioner and storage adapter own the private files and credentials.

Local signed-image boot and isolated Cloud attach tests cover runtime activation, Relay registration, and terminal reconnection. Hosted acceptance also requires exercising first provisioning, hibernation and opaque R2 backup, replacement restore, re-registration, and attach through the hosted binding.
