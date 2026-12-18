# 按键到像素同机对比

检测阈值：变化像素 ≥ 20，超时 500 ms。延迟 = 合成按键注入时刻到 ScreenCaptureKit 报告该帧上屏时刻；不含面板扫描与像素响应，见「误差校准」。

| 终端 | 版本 | 刷新率 | 有效样本 | 未命中 | 不稳定 | p50 ms | p95 ms | p99 ms | 最小 ms | 最大 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ghostty | 1.4.0 | 120 Hz | 120 | 0 | 0 | 32.6 | 50.0 | 52.6 | 22.8 | 57.4 |
| nsh-poc | 1.0.0 | 120 Hz | 120 | 0 | 0 | 35.7 | 43.7 | 47.7 | 21.5 | 53.5 |
| ghostty | 1.4.0 | 60 Hz | 120 | 0 | 0 | 43.0 | 53.9 | 63.5 | 26.7 | 64.0 |
| ghostty | 1.4.0 | 60 Hz | 120 | 0 | 0 | 43.1 | 56.2 | 60.3 | 26.8 | 63.1 |
| nsh-poc | 1.0.0 | 60 Hz | 120 | 0 | 0 | 62.8 | 73.1 | 80.2 | 39.4 | 80.2 |

## 误差校准

手机慢动作抽查（物理按键压到底到字符亮起）对比自动工具同终端同刷新率的 p50，差值在一个显示帧以内为一致。

- 尚无慢动作抽查数据。

## 环境

- 机型：Mac14,10
- 系统：macOS 27.2.1 (26B131)
- Sigo 提交：a9625c19

| 终端 | 版本 | 显示器 | 窗口（pt） | 字体 | 开始时间 |
| --- | --- | --- | --- | --- | --- |
| ghostty | 1.4.0 | Built-in Retina Display | 1200×800 | Menlo 14 | 2026-12-18T04:36:20.360Z |
| nsh-poc | 1.0.0 | Built-in Retina Display | 1200×800 | JetBrains Mono 14 | 2026-12-18T04:30:45.875Z |
| ghostty | 1.4.0 | DELL U2421E (2) | 1200×800 | Menlo 14 | 2026-12-18T04:42:04.948Z |
| ghostty | 1.4.0 | DELL U2421E (2) | 1200×800 | Menlo 14 | 2026-12-18T04:34:34.049Z |
| nsh-poc | 1.0.0 | DELL U2421E (2) | 1200×800 | JetBrains Mono 14 | 2026-12-18T04:40:27.780Z |

## 复跑命令

```sh
node tooling/bench/key-to-pixel/cli.ts run --terminal ghostty --pid 29276 --samples 120 --warmup 5 --roi 0,30,1200,760 --font 'Menlo 14' --select-input-source com.apple.keylayout.ABC --output /Users/leen/repos/github/sigoai/sigo/.worktrees/proto-sigo-1041-nsh-poc/prototypes/nsh-poc/target/evidence/k2p/ghostty-120hz.json
node tooling/bench/key-to-pixel/cli.ts run --terminal nsh-poc --pid 25422 --samples 120 --warmup 5 --roi 8,92,1180,680 --font 'JetBrains Mono 14' --select-input-source com.apple.keylayout.ABC --output /Users/leen/repos/github/sigoai/sigo/.worktrees/proto-sigo-1041-nsh-poc/prototypes/nsh-poc/target/evidence/k2p/nsh-poc-120hz.json
node tooling/bench/key-to-pixel/cli.ts run --terminal ghostty --pid 29276 --samples 120 --warmup 5 --roi 0,30,1200,760 --font 'Menlo 14' --select-input-source com.apple.keylayout.ABC --output /Users/leen/repos/github/sigoai/sigo/.worktrees/proto-sigo-1041-nsh-poc/prototypes/nsh-poc/target/evidence/k2p/ghostty-60hz-r2.json
node tooling/bench/key-to-pixel/cli.ts run --terminal ghostty --pid 29276 --samples 120 --warmup 5 --roi 0,30,1200,760 --font 'Menlo 14' --select-input-source com.apple.keylayout.ABC --output /Users/leen/repos/github/sigoai/sigo/.worktrees/proto-sigo-1041-nsh-poc/prototypes/nsh-poc/target/evidence/k2p/ghostty-120hz.json
node tooling/bench/key-to-pixel/cli.ts run --terminal nsh-poc --pid 25422 --samples 120 --warmup 5 --roi 8,92,1180,680 --font 'JetBrains Mono 14' --select-input-source com.apple.keylayout.ABC --output /Users/leen/repos/github/sigoai/sigo/.worktrees/proto-sigo-1041-nsh-poc/prototypes/nsh-poc/target/evidence/k2p/nsh-poc-60hz.json
```
