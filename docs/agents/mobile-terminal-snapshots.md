# Mobile terminal snapshots

The observing Terminal view can request a JSON snapshot from the same native Ghostty parser that handles output and input. Capturing a snapshot does not resize that parser, request a PTY resize, or change input ownership. iOS reads under Ghostty's renderer lock. Android reads the same parser on the UI thread through libghostty-vt. Both read after earlier output so each response describes one coherent parser state.

## Native bridge contract

`readObserverSnapshot()` resolves to a JSON object encoded as a string, or `null` when the native state is unavailable or exceeds the capture budget.

- `cols` and `rows` are the parser's source grid dimensions. `fontPoints` is optional and gives the native font size in iOS points or Android density-independent pixels. `screen` identifies the `primary` or `alternate` screen.
- `layout` is `flow` for a safe main-screen text region. `grid` retains the native surface and uses an empty `rowsInHistory` array. `pending` also carries an empty array and keeps the previously committed view while Ghostty accumulates a synchronized update. Alternate screens, mouse reporting, placed images, incomplete data, and ambiguous coordinate-driven layouts keep the native grid.
- `rowsInHistory` lists source rows from oldest retained to newest. A row may include a stable `id`. Its `wrapped` flag means the next source row continues the current logical line. Each cell gives `text`, `columns` (one or two), `style` (the shared terminal style bits), optional `foreground` and `background` CSS hex colors, and optional OSC 8 `link`. Include blank interior cells and omit wide-cell spacers. A wide glyph and its combining code points form one cell record.
- A projected row identifies its logical line and offset in source columns. Copy joins each logical line's glyphs and inserts line breaks only at source row boundaries that end a logical line.

Both platforms recognize inline transcript writes inside a synchronized update with a top-aligned, full-width scrolling region and sequential linefeeds. The view projects that confirmed transcript region and leaves coordinate-driven controls to the native screen when control resumes. A late attach seed from herdr-core is a flattened screen. Recognized Codex metadata permits reflow at that boundary, while the snapshot preserves the seed's CRLFs and missing OSC 8 data as supplied by core. Terminal titles play no part in classification. The history capture is bounded to at most 512 rows (or the active grid), with a cell budget for wide grids and a serialized size limit. The optional `historyTruncated` flag signals that older retained rows remain in the native parser beyond the capture budget.

## Native builds

The iOS, Android, and EAS entrypoints all run `node apps/mobile/scripts/prepare-ghostty.mjs <platform>` before Expo builds the app. [ghostty.json](../../tooling/ghostty/ghostty.json) pins the source commit, Zig version, and ordered patches shared with WebAssembly and Desktop. Its `mobilePrebuilds` entry pins the build identity and archive SHA-256 for each mobile platform. The Android identity also covers the JNI bridge and its NDK/CMake build inputs.

Matching binaries are downloaded before the source builder runs. Android packages the released `libexpolibghostty.so` for arm64-v8a and x86_64. iOS uses `GhosttyKit.xcframework` with device and simulator slices. Verified archive downloads are cached under `ghostty-native-prebuilds` in `~/.cache/sigo` (or `$XDG_CACHE_HOME/sigo`). An archive with the wrong digest or missing files stops the build.

When there is no matching release asset, the prep script verifies and downloads the pinned Zig compiler and Ghostty source, applies the patches, and builds locally. An edited patch must have its updated SHA-256 in `ghostty.json` before it can be compiled. The resulting new build identity bypasses older prebuilds. Source builds cache outputs under `ghostty-ios` and `ghostty-android`. The iOS source build requires the selected Xcode's Metal Toolchain, installed with `xcodebuild -downloadComponent MetalToolchain`. On Android, install the NDK and CMake and point `ANDROID_HOME` to the SDK if needed. Gradle links the JNI bridge against the prepared libghostty-vt headers and static archives when using the source fallback.

### Publish prebuilt artifacts

The [Mobile Ghostty native libraries workflow](../../.github/workflows/mobile-ghostty-native.yml) runs the source asset builder on matching branch pushes and manual runs. To publish, push an unused `mobile-ghostty-vX.Y.Z` tag pointing to the reviewed source commit in `sigoai/sigo`. The tag run publishes a dedicated GitHub Release with both archives, `SHA256SUMS`, and `mobile-prebuilds.json`. After checking both released archives against those digests, copy the object from `mobile-prebuilds.json` into the `mobilePrebuilds` field of `ghostty.json` and commit it. These values come from the published archives.

### Native snapshot tests

Android C ABI tests use the same Ghostty replay command as iOS with `-Demit-lib-vt -Dsimd=false`. Parser replies return through the Expo write call and use the current input epoch. The transport checks ownership and sends directly without entering the deliberate-input path.

Deterministic native tests are in the Ghostty patch. In a prepared Ghostty source checkout, run `zig build test-lib-vt -Dtest-filter='mobile snapshot'` with the same pinned Zig toolchain.
