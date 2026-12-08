# 卡片 Chat 视图的数据源：调研

调研日期：2026-11-27。全部来自本机实测：herdr-core（`hc schema`、`hc get`、`hc ls`）、herdr 桌面版（`herdr pane list`）、Claude Code 2.1.332、Codex 0.171/0.172、opencode（本机安装版本）。没有查官方文档，下面的格式结论都只对这些版本成立。

背景：卡片主体要能在 TUI 和 ChatUI 之间切换。方向是以 PTY 作为唯一事实源，Chat 读 agent 的结构化日志做投影，输入仍然注入同一个 PTY。本调研回答三个问题：每个 agent 的会话日志放在哪里、是什么格式；怎么从 core 的终端找到它对应的会话；Sigo 怎么读到这些日志。

## 结论摘要

- **herdr-core 不提供会话身份。** `terminal.get` 给出 `foreground.pid`、`foreground.argv`、`cwd`，以及 `status.app`（claude-code / codex / opencode），但没有 agent 的 session id。状态来自程序自己发出的 OSC 7501 记录，字段只有 `app/state/kind/msg/progress/title`。置信度：高。
- **herdr 桌面版已经有会话身份，但走的不是 core。** herdr 装在 Claude 和 Codex 里的 hook 会调用 `pane.report_agent_session`，上报 `session_id` 和 `transcript_path`。`herdr pane list` 能看到 `agent_session.value`。这条通道连的是 herdr 桌面的 socket（`HERDR_SOCKET_PATH`），不是 hc core。置信度：高。
- **Claude Code：能可靠映射，不需要上游配合。** `~/.claude/sessions/<pid>.json` 记录 `sessionId`、`cwd`、`status`，文件随会话更新。用 core 给的 `foreground.pid` 读这个文件，得到 sessionId，再拼出 `~/.claude/projects/<cwd 编码>/<sessionId>.jsonl`。置信度：高（在 t1bk、pid 26482 上实测打通）。
- **Claude JSONL 能用，但是私有格式。** 对话相关的记录是 `user` / `assistant`，content block 有 `text`、`thinking`、`tool_use`、`tool_result`。此外还混着 `attachment`、`api-request*`、`mode`、`permission-mode`、`ai-title`、`queue-operation` 等十几种内部类型，字段会随版本变动。助手消息是在一个 block 完成后才写入，不是逐 token 写，所以 Chat 只能按 block 刷新，看不到打字效果。置信度：高。
- **Codex：格式清楚，映射要靠推断。** rollout 文件在 `~/.codex/sessions/YYYY/MM/DD/rollout-<时间>-<id>.jsonl`。首行 `session_meta` 带 `id`、`cwd`；之后是 `response_item`（message）、`event_msg`（task_started、task_complete、item_completed、token_count）和 `turn_context`。Codex 不会一直打开 rollout 文件，`lsof` 查不到，所以 pid 映射不到文件。只能用「cwd 相同 + 进程启动时间 ≈ 会话时间 + 最近写入」来推断，或者用 hook 上报：Codex `hooks.json` 支持 SessionStart、UserPromptSubmit、PreToolUse、PermissionRequest、Stop 等事件，hook 输入里有 `session_id`。置信度：格式高，映射中。
- **opencode：最结构化，有实时事件。** 数据在 SQLite（`~/.local/share/opencode/opencode.db`，有 `session`、`message`、`part`、`event`、`permission` 等表）。插件 API 能收到 `session.status`、`session.idle`、`session.created`，以及按 part 更新的消息事件，可以做流式。TUI 进程同时监听一个本机 HTTP 端口。会话映射可以写一个 Sigo 插件，把 `sessionID` 和 pid 上报出来。置信度：中（表和事件名实测过，字段没有细看）。
- **远程机器也能读。** core 的 `file.read` 支持 `on`（其他机器）和 `offset`，Companion 可以对 `tx/t5` 这类远程终端按偏移增量读取日志，不需要额外通道。置信度：高（读的是 schema，没有对远程实测）。
- **Chat 里看不到权限请求本身。** 日志只记录已经发生的事，待确认的权限请求要等决定之后才写进去。等待中的提问只能靠 core 的 `status`：`state=blocked` 时 `kind` 为 permission / question / auth，`msg` 是问题文本。Chat 视图的「等你处理」卡片用这些字段渲染，回答走 ADR-0007 的 `inbox/reply` 路径。置信度：高。

## 映射方案对比

| 方案                                        | Claude                                                  | Codex                      | opencode                        | 代价                                    |
| ------------------------------------------- | ------------------------------------------------------- | -------------------------- | ------------------------------- | --------------------------------------- |
| A. pid 推断（Sigo 本地）                    | `sessions/<pid>.json`，精确                             | cwd + 时间推断，有误配风险 | 查 SQLite 里 cwd 匹配的最近会话 | 零上游依赖；三套私有路径                |
| B. Sigo 自己装 hook / 插件                  | SessionStart hook                                       | SessionStart hook          | 插件                            | 要改用户的 agent 配置，安装和升级都要管 |
| C. 上游：OSC 7501 或 core 带 `session` 字段 | agent 或 herdr 集成在状态记录里带 session id 和日志路径 | 同左                       | 同左                            | 最干净；依赖 herdr-core 上游            |

推荐：先用 A 做 Claude，它是精确的；同时向上游提 C，因为 herdr 桌面版已经有 `report_agent_session`，把它下沉到 core 是最小的改动。Codex 和 opencode 等 C 落地再做，期间卡片的 Chat 切换对它们置灰，并说明原因。不选 B，因为它要往用户的 agent 配置里写东西，而 herdr 自己的集成已经占了这个位置。

## 对设计的影响

- Chat 是按 block 粒度刷新的投影，不会逐字流式输出。「正在生成」的指示要用 core 的 `status=working` 和 `progress` 来表达，不要假装是流式。
- 权限请求、提问、认证这三类等待状态，在 Chat 里画成原生的「等你处理」卡片，数据来自 `status`，不来自日志。
- `/clear`、`/resume` 会换 sessionId。Claude 的 `sessions/<pid>.json` 会跟着更新，投影层需要重新跟随新会话，并在 Chat 里插一条「新会话」分隔线。
- 日志里有 thinking、工具输入输出、文件内容，敏感程度比屏幕内容还高。经中继传输时必须遵守和终端流相同的端到端加密要求。
