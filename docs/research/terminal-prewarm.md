# 本机工作台标签预热原型（SIGO-174）

测量日期：2026-11-29。机器：Apple M2 Pro，macOS 26。hc 0.1.22，隔离 core。对照版本是 `da63852e` 起的热切换策略（只复用最近看过的标签，本机最多 12 个后台窗格，保留 30 秒，ADR-0015）。

## 结论

- 预热后切换不新增查看流，PTY 行列不变，也不接管。32 个终端、3 个 Project、四分屏为主的布局里，随机首次切入 11 个未访问的标签，查看流新增 0 次，探针行列和按键前后一致，每次 1–2 帧出画。
- 后台已经预画过、保留了画布的标签，首次切入耗时 Chromium 20–55 ms、WebKit 42–56 ms、Electron 24–53 ms。
- **p95 ≤ 50 ms 没有达到。** 瓶颈在画布内存：hc 0.1.22 下没有活跃控制者的终端一律是 200×120。每块画布在 dpr 1 下约 13 MB，dpr 2 下约 52 MB。保留全部 32 块画布要 0.4–1.7 GB，超出 256 MiB 预算的四分屏只保留仿真状态。切入这样的标签要重新分配画布并整屏重画，耗时 Chromium 130–230 ms、WebKit 150–210 ms、Electron 97–137 ms。
- 预热不影响前台回显。12 个后台刷屏终端（每个 32 KB/s，5000 行历史）运行时，前台回显 p50 约 45 ms，预热与热切换一致；p95 在 47–50 ms 和 46–47 ms，三轮都没有可重复的回退；没有超过 34 ms 的帧；回显期间隐藏窗格零绘制。代价是 RSS，预热 576–935 MB，热切换 526–578 MB。
- 决定：预热作为可开关的原型合入，默认仍是热切换（`localStorage` 的 `sigo:debug:tab-retention` 写 `prewarm` 时启用）。下面两项改进对两种策略都生效，直接合入。

## 合入的通用改进

1. **每帧只取一次视口**（`packages/terminal-view/src/frame-cells.ts`）。ghostty-web 0.4.0 的 `getLine(y)` 每行都把整屏视口拷出来解析，一帧的工作量随行数平方增长（见 [终端视图性能基线](./terminal-view-performance.md)）。修复后，200×120 的终端在 Chromium 里首次切入：单窗格从约 60 ms 降到 23–30 ms，四分屏从 230–370 ms 降到约 90 ms，之后剩下的开销主要是逐格 `fillText`。
2. **隐藏时一次性预画**（`view.ts`）。隐藏终端停止输出 300 ms 后，排进全局空闲队列画一帧，每次空闲回调只画一个视图；之后这次隐藏期间不再绘制。切回时只需重画之后变化的行。持续有输出的终端等不到安静，就一直不画。
3. **后台预算按实测画布字节记账**。预热标签也计入预算。预算分两轮分配：先给所有标签分配仿真状态，再按顺序把剩余字节分给画布。装不下画布的标签释放画布像素（`setRetainCanvas(false)`），查看流照常保留。
4. 建流后 2 秒内的回放不计入隐藏窗格的后台输出阈值，长历史终端预热时不会一建流就被回收。

## 负载与上限

| 项           | 值                                                                                       |
| ------------ | ---------------------------------------------------------------------------------------- |
| 预热窗格上限 | 48 个窗格（仿真状态 + 查看流）                                                           |
| 预热字节预算 | 256 MiB：每窗格预留 4 MiB 状态，余下给画布                                               |
| 启动预热时间 | 32 个终端 Chromium 2.0–2.6 s、WebKit 4.4 s、Electron 2.5 s（导航到全部后台窗格挂上画布） |
| 后台输出阈值 | 隐藏窗格 256 KB/s（本机），超出即回收该标签且不再预热；建流后 2 秒的回放不计             |
| 刷屏负载     | 12 个终端 × 32 KB/s，5000 行历史，3 个四分屏标签                                         |

## 复跑

```sh
pnpm build
SIGO_TEST_PERF=1 SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts terminal-prewarm --project web
SIGO_TEST_BROWSER_NAME=webkit SIGO_TEST_PERF=1 SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts terminal-prewarm --project web -g "32 个终端"
SIGO_TEST_DESKTOP=1 SIGO_TEST_PERF=1 SIGO_TEST_HC="$(command -v hc)" pnpm exec playwright test \
  --config tooling/tests/playwright.config.ts terminal-prewarm --project desktop
```

`SIGO_TEST_DPR=2` 按 Retina 量画布内存，`SIGO_EVIDENCE_DIR` 指定 JSON 报告目录。用例在指标超标时软失败，报告照常写出。

## 下一步候选

- **画布只覆盖可见视口**：200×120 的网格在 700×400 的窗格里只露出约 1/12，可是画布按整张网格分配、整张重画。改成虚拟化画布（只分配并绘制视口区域）后，画布内存和首次显示开销都会降到窗格尺寸量级，这是让全部标签都能保留画布、达到 50 ms 的前提。改动落在渲染器上，需要另开票。
- 同一终端出现在多个窗格时合并后台状态。本原型仍是每个窗格各一份仿真状态，目前布局里这种情况很少。
