# 一步新建 Space 与终端生命周期（SIGO-197 起复用）

同一台机器上的 Herdr App、rodeo 和 Sigo 读写目标 core 的 `herdr-app` 文档，并用 core 的 `herdr.space` / `herdr.tab`
标签互相挂载终端。这里记录 SIGO-197 实测过的上游行为，后续子票（SIGO-198…201）继续沿用。

## 1. 起隔离 core

按 [shared-layout.md](./shared-layout.md) 的「起隔离 core」启动，加载 `env.sh`。终端地址用 `hc run` 的回复，
不要假定 `t7`。

## 2. 实测基线（0.1.22 / Herdr App 0.1.18 / rodeo 0.2.1，2026-11-29）

### 标签与保留运行

```sh
ADDR=$(hc run --json --bg --no-parent --no-notify --keep \
  --name life --label herdr.space=sp-life --label herdr.tab=tb-life /bin/sh -c 'sleep 300' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["address"])')
hc get "$ADDR" --json     # state=live、keep=true、labels 带 herdr.space/herdr.tab、cwd 是启动目录
hc label "$ADDR" herdr.space= herdr.tab=   # 停放：清掉共享标签
hc get "$ADDR" --json     # state=live、labels {}
hc kill "$ADDR"           # 结束：state=finished、reason=killed
hc rm "$ADDR"             # 从目录移除；之后 hc get 报 not_found
```

- 关闭窗格（保留运行）对应「移出布局 + 清 `herdr.space` / `herdr.tab` + 不结束程序」；结束终端对应 `terminal.kill`
  （Sigo 的 `core.kill` 还会接着 `terminal.rm`）。
- 只有清掉标签后才不会被别的客户端按遗留标签挂回。

### 退出与 core 停止

- `hc run` 不带 `--rm`：程序退出后终端留在目录里（`state=finished`、`rm=false`、带 `exit_code`），Sigo 的退出条
  依赖这条事实。带 `--rm` 的终端退出后从目录移除。
- `hc server stop` 会停放带 `--keep` 的终端；`hc server start` 后同一地址恢复成登录 shell（实测 `zsh -l`），
  `keep=true` 保留。Sigo 新建终端用 `keep:false`，命中的是上面的普通退出路径。

### 自动纳入共享布局（Herdr App）

```sh
HC_SOCKET="$HC_SOCKET" HC_SESSION="$HC_SESSION" HOME="$HOME" \
  /Applications/Herdr.app/Contents/MacOS/Herdr > "$ROOT/herdr.log" 2>&1 &
hc run --json --bg --no-parent --no-notify --keep \
  --label herdr.space=sp-life --label herdr.tab=tb-life /bin/sh -c 'sleep 300'
```

实测 Herdr App 0.1.18 把带标签的终端自动写进 `herdr-app`：Space id 保留 `sp-life`、Tab id 保留 `tb-life`、
`name` 为空、`folder` 是终端实际 cwd。它认 `herdr.space`（归属 Space）和 `herdr.tab`（放进哪个标签）。

### rodeo

```sh
printf '[experimental]\nallow_nested = true\n' > "$HOME/rodeo/config.toml"
hc run --json --bg --no-parent --no-notify --name rodeo rodeo
```

rodeo 0.2.1 跑在同一 core 的终端里时，写入自己的 Space / 标签到同一份 `herdr-app`（实测版本 1，Space id
`spb555…`）。不设 `experimental.allow_nested` 时它会拒绝在 hc 终端里嵌套启动。

## 3. Sigo 的断言

- 点一次「＋」（侧栏组头或 ⌘K）直接建 Space、首个标签和登录 shell，名称按 `folder` 自动生成，焦点交给首个窗格。
- 新终端 labels 必须是 `herdr.space=<space id>`、`herdr.tab=<tab id>`；写布局遇到冲突时，如果终端已经被外部客户端
  挂进共享文档，不追加第二份、不收回终端。
- 关闭窗格（保留运行）后终端 `state=live`、共享标签为空；结束终端后 `hc get` 报 `not_found`。
- 关掉客户端页面后布局不变、运行中的终端仍为 `live`，其他客户端可以接着接续。

自动化覆盖：`tooling/tests/space-lifecycle.spec.ts`（真实 core）、`tooling/tests/spaces-by-computer.spec.ts`、
`apps/host-daemon/test/create-terminal*.test.ts` (conflicts, external mounts, and folder fallback).

## 4. 清理

```sh
bash tooling/accept/isolated-core.sh down "$ROOT"
```

只停本次 `$ROOT` 的 core；先退出本次启动的 Herdr App、rodeo 和终端，不要动日常 core。
