# Size of the sigo executable (SIGO-1433)

Date: 2026-12-29. Scope: where the 2.40 MB growth of the Linux x86_64 musl release between `337470d6e` and `31fe25050` came from, and what reduces its size without removing a feature or relaxing another budget of [ADR-0072](../adr/0072-rust-host-daemon-and-sigo-cli.md).

## Method

Local builds use the release profile for `x86_64-unknown-linux-musl` on an Apple Silicon Mac: `cargo-zigbuild` compiles the C code, symbols are kept, and `rust-lld` links. The tables show the bytes of the loaded sections, which is the size of the stripped file without its headers. Linking the same objects with GNU ld 2.42, the version on the CI runners, gives the same size within 5 KB.

The local build of `31fe25050` is 22,085,560 bytes. CI run 52332618405 measured 21,885,888 bytes for the same commit, 0.9% less. Compare local numbers only with each other. The budget applies to the CI number.

`llvm-nm` lists every function with its size. A function counts for the first-party crate its symbol names.

```sh
CARGO_PROFILE_RELEASE_STRIP=none cargo-zigbuild rustc --release --locked \
  --target x86_64-unknown-linux-musl -p sigo --bin sigo -- \
  -C linker-flavor=ld.lld -C linker=<wrapper around rust-lld> -C link-self-contained=yes
llvm-nm -S --defined-only target/x86_64-unknown-linux-musl/release/sigo | llvm-cxxfilt
```

The wrapper splits the `-Wl,` arguments of `crates/sigo/build.rs`, because the linker of `zig` rejects `-z pack-relative-relocs`.

## Where the growth came from

| Commit      | Local size | CI size                |
| ----------- | ---------- | ---------------------- |
| `337470d6e` | 19,672,668 | 19,481,152             |
| `3c4bffae1` | 19,993,316 | 19,804,992             |
| `fae131e69` | 20,851,872 | 20,661,056             |
| `31fe25050` | 22,085,560 | 21,885,888 (20.87 MiB) |

Code growth by crate, in bytes:

| Crate             | `3c4bffae1` to `fae131e69` | `337470d6e` to `31fe25050` |
| ----------------- | -------------------------- | -------------------------- |
| `sigo_chat_apps`  | +253,199                   | +751,893                   |
| `markdown`        | +104,079                   | +111,063                   |
| `sigo_store`      | +85,297                    | +208,842                   |
| `sigo_runtime`    | +82,721                    | +122,865                   |
| `sigo_protocol`   | +53,917                    | +136,331                   |
| `sigo_connectors` | +971                       | +150,611                   |
| `sigo_attempts`   | 0 (did not exist)          | +632,648                   |
| `sigo_bots`       | +13,609                    | -519,483                   |
| All code          | +611,232                   | +2,018,743                 |

- The growth from `3c4bffae1` to `fae131e69` is Telegram and Bot conversations (SIGO-1333, SIGO-1334). `markdown` came with it and also adds about 100 KB of tables.
- Over the whole window, chat apps (Telegram, then Lark) are the largest source. Attempts moved out of `sigo_bots`, so the two crates together grew by 113 KB.
- `sigo_store` grows with its callers: each query compiles its own copy of the generic read or write path.

No accidental dependency caused the growth. It is feature code, so the reduction has to come from how that code compiles.

## What reduced it

| Change                                                                                      | Size after | Saved     |
| ------------------------------------------------------------------------------------------- | ---------- | --------- |
| Before                                                                                      | 22,085,560 |           |
| LLVM machine outliner on x86_64 musl                                                        | 20,946,292 | 1,139,268 |
| SQLite without FTS3, FTS5, RTREE and DBSTAT; RPC call flow and store queueing compiled once | 20,391,764 | 554,528   |
| Protobuf descriptors of `sigo api` compressed (187,099 to 47,262 bytes)                     | 20,264,228 | 127,536   |
| Async functions that several crates call return a boxed future                              | 19,960,124 | 304,104   |
| Total                                                                                       |            | 2,125,436 |

**A plain `async fn` is compiled again in every crate that awaits it.** Before the last change, 3,006 functions existed in more than one copy, 692,572 bytes in total. LLVM does not merge the copies, because each refers to its own copies of other functions and tables. A function that returns `BoxFuture` is compiled once, in its own crate, together with everything it calls. The cost is one allocation per call. Use it for functions that several crates await and that do I/O. Do not use it on the terminal byte path: `MuxStream::send` and `MuxStream::recv` keep plain futures.

## What did not help

| Attempt                                               | Result                                                                   |
| ----------------------------------------------------- | ------------------------------------------------------------------------ |
| `-machine-outliner-reruns=2`                          | 2 KB larger                                                              |
| `-C force-unwind-tables=no`                           | No change: `panic = "abort"` already omits them                          |
| Extra LLVM passes that merge equal functions          | No change with fat LTO                                                   |
| One boxed task type for all one-off SQLite operations | No gain                                                                  |
| Function alignment                                    | Only 10 KB of padding exists                                             |
| One JSON deserializer per type                        | At most 76 KB, spread over many types                                    |
| Identical code folding in `rust-lld`                  | Saves 0.13 MiB, but changes the linker of the release. Kept as a reserve |

## What is left

- Identical code folding, as above.
- HTTP/2 in `reqwest`: about 156 KB of `h2` code. Requests to the Service would use HTTP/1.1.
- The Secret Service client on Linux (`zbus`, `secret-service`): about 460 KB. It needs another way to reach the keyring.
- YAML front matter of skills (`serde-saphyr`): about 246 KB for one call site.
