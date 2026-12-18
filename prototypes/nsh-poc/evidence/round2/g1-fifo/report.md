# 按键到像素同机对比

检测阈值：变化像素 ≥ 20，超时 500 ms。延迟 = 合成按键注入时刻到 ScreenCaptureKit 报告该帧上屏时刻；不含面板扫描与像素响应，见「误差校准」。

| 终端 | 版本 | 刷新率 | 有效样本 | 未命中 | 不稳定 | p50 ms | p95 ms | p99 ms | 最小 ms | 最大 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| nsh-poc | 1.0.0 | 120 Hz | 120 | 0 | 0 | 20.1 | 29.2 | 48.6 | 12.9 | 50.2 |

## 误差校准

手机慢动作抽查（物理按键压到底到字符亮起）对比自动工具同终端同刷新率的 p50，差值在一个显示帧以内为一致。

- 尚无慢动作抽查数据。

## 环境

- 机型：Mac14,10
- 系统：macOS 27.2.1 (26B131)
- Sigo 提交：7aa869af

| 终端 | 版本 | 显示器 | 窗口（pt） | 字体 | 开始时间 |
| --- | --- | --- | --- | --- | --- |
| nsh-poc | 1.0.0 | Built-in Retina Display | 1200×800 | JetBrains Mono 14 | 2026-12-18T10:42:57.150Z |

## 复跑命令

```sh
node tooling/bench/key-to-pixel/cli.ts run --pid 99237 --samples 120 --warmup 5 --terminal nsh-poc --roi 8,92,1180,680 --font 'JetBrains Mono 14' --select-input-source com.apple.keylayout.ABC --output /Users/leen/repos/github/sigoai/sigo/.worktrees/proto-sigo-1041-nsh-poc/prototypes/nsh-poc/evidence/round2/g1-fifo/nsh-120hz-fifo.json
```
