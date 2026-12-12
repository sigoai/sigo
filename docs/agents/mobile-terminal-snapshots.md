# Mobile terminal snapshots

The observing Terminal view can request a JSON snapshot from the same native Ghostty parser that handles output and input. Capturing a snapshot does not resize that parser, request a PTY resize, or change input ownership. iOS reads under Ghostty's renderer lock. Android reads the same parser on the UI thread through libghostty-vt. Both read after earlier output so each response describes one coherent parser state.

## Native bridge contract

`readObserverSnapshot()` resolves to a JSON object encoded as a string, or `null` when the native state is unavailable or exceeds the capture budget.

- `cols` and `rows` are the parser's source grid dimensions. `fontPoints` is optional and gives the native font size in iOS points or Android density-independent pixels. `screen` identifies the `primary` or `alternate` screen.
- `layout` is `flow` for a safe main-screen text region. `grid` retains the native surface and uses an empty `rowsInHistory` array. `pending` also carries an empty array and keeps the previously committed view while Ghostty accumulates a synchronized update. Alternate screens, mouse reporting, placed images, incomplete data, and ambiguous coordinate-driven layouts keep the native grid.
- `rowsInHistory` lists source rows from oldest retained to newest. A row may include a stable `id`. Its `wrapped` flag means the next source row continues the current logical line. Each cell gives `text`, `columns` (one or two), `style` (the shared terminal style bits), optional `foreground` and `background` CSS hex colors, and optional OSC 8 `link`. Include blank interior cells and omit wide-cell spacers. A wide glyph and its combining code points form one cell record.
- A projected row identifies its logical line and offset in source columns. Copy joins each logical line's glyphs and inserts line breaks only at source row boundaries that end a logical line.

Both platforms recognize inline transcript writes inside a synchronized update with a top-aligned, full-width scrolling region and sequential linefeeds. The view projects that confirmed transcript region and leaves coordinate-driven controls to the native screen when control resumes. A late attach seed from herdr-core is a flattened screen. Recognized Codex metadata permits reflow at that boundary, while the snapshot preserves the seed's CRLFs and missing OSC 8 data as supplied by core. Terminal titles play no part in classification. The history capture is bounded to at most 512 rows (or the active grid), with a cell budget for wide grids and a serialized size limit. The optional `historyTruncated` flag signals that older retained rows remain in the native parser beyond the capture budget.

## Android source build

`node apps/mobile/scripts/prepare-ghostty.mjs android` installs patched libghostty-vt headers and static archives for arm64-v8a and x86_64. The local Android and EAS entrypoints call it before building the Expo app. The Android JNI bridge uses the Ghostty C API with a separate snapshot patch. Install the Android NDK and set `ANDROID_HOME` to the SDK directory if it is outside the platform default.

The Android C ABI tests use the same Ghostty replay command as iOS with `-Demit-lib-vt -Dsimd=false`. Parser replies return through the Expo write call and use the current input epoch. The transport checks ownership and sends directly, without entering the deliberate-input path.

## iOS source build

`node apps/mobile/scripts/prepare-ghostty.mjs ios` builds the GhosttyKit XCFramework from the pinned source and the iOS embedded renderer patch. The native iOS and EAS entrypoints call this before the Expo build. Install the Metal Toolchain for the selected Xcode with `xcodebuild -downloadComponent MetalToolchain`.

Both mobile builds and WebAssembly use the source commit, Zig version, and patch checksums from [ghostty.json](../../packages/terminal-vt/ghostty.json). Each platform applies its listed patches in manifest order. The scripts download and verify Zig and Ghostty source once per cache key under `~/.cache/sigo` (or `$XDG_CACHE_HOME/sigo`). Mobile archives are cached under `ghostty-ios` and `ghostty-android` there.

Deterministic native tests are in the Ghostty patch. In a prepared Ghostty source checkout, run `zig build test-lib-vt -Dtest-filter='mobile snapshot'` with the same pinned Zig toolchain.
