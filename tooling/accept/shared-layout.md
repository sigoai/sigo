# 共连隔离 core 的共享布局场景（SIGO-196 起复用）

同一台机器上的 Herdr App、rodeo 和 Sigo 都读写目标 core 的 `herdr-app` 文档。这个场景用隔离 core 验证
「一端改名 / 改标签 / 分屏，另外两端不用刷新就能看到」，后续子票（SIGO-197…201）复用同一套启动方式。

## 1. 起隔离 core

```sh
ROOT=$(bash tooling/accept/isolated-core.sh up) && . "$ROOT/env.sh"
hc --version
ADDR=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["address"])' "$ROOT/probe-run.json")
```

`env.sh` 里是本次的 `HOME`、`XDG_*`、`HC_SESSION` 和 `HC_SOCKET`；`ADDR` 是探针终端（实测通常是 `t1`）。
先写一份带 Space、标签和窗格的布局，三个客户端都从它开始：

```sh
python3 - "$ADDR" <<'EOF'
import json, os, socket, sys
address = sys.argv[1]
core = os.environ["HC_SOCKET"]
value = {
    "spaces": [{
        "id": "sp-shared",
        "name": "共享布局",
        "folder": "",
        "tabs": [{
            "id": "tb-shared",
            "name": "验收",
            "root": {
                "id": "g-shared",
                "type": "row",
                "children": [
                    {"id": "p-left", "type": "block", "content": {"terminal": address}},
                ],
            },
        }],
    }],
}
s = socket.socket(socket.AF_UNIX)
s.connect(core)
requests = [
    {"jsonrpc": "2.0", "id": 1, "method": "hello", "params": {"generation": 1}},
    {"jsonrpc": "2.0", "id": 2, "method": "doc.set",
     "params": {"name": "herdr-app", "version": 0, "value": value}},
]
s.sendall("".join(json.dumps(item) + "\n" for item in requests).encode())
f = s.makefile()
f.readline()
print(f.readline().strip())
EOF
```

## 2. 三个客户端

Herdr App（本机实测 0.1.18）：

```sh
HC_SOCKET="$HC_SOCKET" HC_SESSION="$HC_SESSION" HOME="$HOME" \
  /Applications/Herdr.app/Contents/MacOS/Herdr > "$ROOT/herdr.log" 2>&1 &
```

rodeo（本机实测 0.2.1）跑在同一个 core 的终端里，`HC_*` 从当前 shell 继承：

```sh
hc run --bg --no-parent --no-notify --name rodeo rodeo
```

Sigo（先 `pnpm build`）：

```sh
SIGO_STATE_DIR="$ROOT/sigo-state" ./target/release/sigo daemon run
# In a second shell with the same $ROOT/env.sh loaded:
SIGO_STATE_DIR="$ROOT/sigo-state" ./target/release/sigo open
```

## 3. 记录基线

每轮验收至少记下这些字段（写进票的证据）：

| 字段               | 取值方式                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 客户端版本         | Herdr App：`defaults read /Applications/Herdr.app/Contents/Info.plist CFBundleShortVersionString`；rodeo：`rodeo --version`；Sigo：`git rev-parse HEAD` |
| core 版本与身份    | `hc --version`；`HC_SOCKET` 路径；hello 回复里的 `core.id`                                                                                              |
| Space ID           | 布局文档里的 `spaces[].id`                                                                                                                              |
| 共享文档版本       | `doc.get` 回复的 `version`（每次改动后 +1）                                                                                                             |
| 终端地址与实际 cwd | 布局里的 `content.terminal`；`hc get <地址> --json` 的 `cwd`                                                                                            |

看文档变化用 `hc events --json --doc herdr-app`（只给名字和版本）；看完整文档用 `hc` 的 `doc.get`，
或上面那段 Python 换成 `doc.get`。

## 4. 轮换操作

1. 在 Herdr App 里把 Space 改名，另两端观察侧栏和标签栏（Sigo 不刷新页面）。
2. 在 rodeo 里改标签名、分屏，另两端观察标签和窗格数量。
3. 在 Sigo 里改标签名或拖动分隔线，Herdr App / rodeo 观察同一份文档。
4. 记录每一步后的文档版本、Space ID、终端地址和实际 cwd。

Sigo 的当前 Space、焦点窗格和侧栏折叠是本端视图，不写进共享文档；另外两端停在不同 Space 是预期行为。

## 5. 清理

```sh
bash tooling/accept/isolated-core.sh down "$ROOT"
```

只停本次 `$ROOT` 的 core；Herdr App 和 rodeo 若还在运行，先退出它们。不要对日常 core 做任何操作。

新建 Space、`herdr.space` / `herdr.tab` 标签、关闭与保留运行、退出清理的实测基线见
[terminal-lifecycle.md](./terminal-lifecycle.md)。

## 6. 工作树分组与顺序（SIGO-198 起）

侧栏按各 Space 实际所在的检出归组，并把归组后的完整顺序写回同一份文档。三端共连时两端算出的目标顺序相同，
写一次后版本稳定、不往返改写。可重跑的真实 core 场景：

```sh
SIGO_TEST_HC="$(command -v hc)" playwright test --config tooling/tests/playwright.config.ts \
  tooling/tests/space-worktree-groups.spec.ts
# 加真实 Herdr App 与 rodeo：
SIGO_TEST_HC="$(command -v hc)" SIGO_TEST_THREE_CLIENTS=1 playwright test \
  --config tooling/tests/playwright.config.ts tooling/tests/space-worktree-groups.spec.ts
```

Herdr App 的规则见 `defaults/mods/spaces/main.js` 的 `ordered()`（本机实测 0.1.18）；rodeo 只读同一批 Space id。

## 7. 打开或新建工作树 Space（SIGO-199 起）

工作树入口按当前 Space 实际仓库的 `git worktree list` 列检出：已有 Space 的直接进入，没有 Space 的以该目录新建；
也可以从当前检出新建工作树后直接进入。可重跑的真实 core 场景：

```sh
SIGO_TEST_HC="$(command -v hc)" playwright test --config tooling/tests/playwright.config.ts \
  tooling/tests/worktree-entry.spec.ts
```

手工验收时在同一个隔离 core 上准备主检出、一个有关联工作树 Space 的检出和一个没有 Space 的检出，
分别从 Sigo 进入与新建；用 `hc get <address> --json` 核对首个终端的 `cwd`、`herdr.space` / `herdr.tab` 标签，
再在 Herdr App / rodeo 里打开同一份 `herdr-app` 文档确认能进入该 Space。只清理本次 `$ROOT` 的 core 和终端。
