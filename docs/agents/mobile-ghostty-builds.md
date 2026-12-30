# Mobile Ghostty builds

The iOS, Android, and EAS entrypoints all run `node apps/mobile/scripts/prepare-ghostty.mjs <platform>` before Expo builds the app. [ghostty.json](../../tooling/ghostty/ghostty.json) pins the source commit, Zig version, and ordered patches shared with WebAssembly and Desktop. Its `mobilePrebuilds` entry pins the build identity and archive SHA-256 for each mobile platform. The Android identity also covers the JNI bridge and its NDK/CMake build inputs.

Matching binaries are downloaded before the source builder runs. Android packages the released `libexpolibghostty.so` for arm64-v8a and x86_64. iOS uses `GhosttyKit.xcframework` with device and simulator slices. Verified archive downloads are cached under `ghostty-native-prebuilds` in `~/.cache/sigo` (or `$XDG_CACHE_HOME/sigo`). An archive with the wrong digest or missing files stops the build.

When there is no matching release asset, the prep script verifies and downloads the pinned Zig compiler and Ghostty source, applies the patches, and builds locally. An edited patch must have its updated SHA-256 in `ghostty.json` before it can be compiled. The resulting new build identity bypasses older prebuilds. Source builds cache outputs under `ghostty-ios` and `ghostty-android`. The iOS source build requires the selected Xcode's Metal Toolchain, installed with `xcodebuild -downloadComponent MetalToolchain`. On Android, install the NDK and CMake and point `ANDROID_HOME` to the SDK if needed. Gradle links the JNI bridge against the prepared libghostty-vt headers and static archives when using the source fallback.

## Publish prebuilt artifacts

The [Mobile Ghostty native libraries workflow](../../.github/workflows/mobile-ghostty-native.yml) runs the source asset builder on matching branch pushes and manual runs. To publish, push an unused `mobile-ghostty-vX.Y.Z` tag pointing to the reviewed source commit in `sigoai/sigo`. The tag run publishes a dedicated GitHub Release with both archives, `SHA256SUMS`, and `mobile-prebuilds.json`. After checking both released archives against those digests, copy the object from `mobile-prebuilds.json` into the `mobilePrebuilds` field of `ghostty.json` and commit it. These values come from the published archives.

## What the iOS patches add

The iOS app draws with Ghostty's full surface, whose parser runs on Ghostty's IO thread. Android drives libghostty-vt directly and needs no patch of its own for these.

- `ios-terminal-replies.patch`: `ghostty_surface_set_terminal_replies`. With replies off, the surface answers no terminal queries and reports no mouse or focus events, because herdr-core answers for the phone. The one exception is `TerminalSurface.sendProgramScroll`: it turns them on for that call, so that a drag reaches a program that asked for the mouse as wheel events.
- `ios-terminal-state.patch`: `ghostty_surface_input_modes`, the modes the key bar encodes for, and `ghostty_surface_parser_grid`, the grid the parser has now. The view reports a new size before the parser has it, and output written in between would wrap at the old width.
