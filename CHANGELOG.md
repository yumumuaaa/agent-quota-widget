# 更新日志 / Changelog

格式参照 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。
Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/); versions follow [Semantic Versioning](https://semver.org/).

## [0.6.0] - 2026-12-23

### 新增
- Grok Build 球：只读显示每周（或每月）已用 %、重置时间、套餐名，有预付余额也会写出。由官方 `grok` 命令行自己查额度（ACP `_x.ai/billing`），备选读 `~/.grok/auth.json` 只发给 xAI 自己的地址；结果缓存 5 分钟。
- 接口没给百分比时球上显示「?」、悬停写「未知」，不当成 0%。
- 悬停 Grok 球显示正在运行和过去 1 小时结束的 Grok 任务：
  - 命令行会话（`~/.grok/sessions/`）：标题、目录、模型、时长、token。
  - 新版后台运行（`~/.grok/agent-host/`，每次运行一个后台进程）：进程活着即算正在跑；token 从运行日志逐次累加，长任务可能略少，已标注。
  - 桌面版会话：只有标题和时长，token 不在本机记录，写「拿不到」。

## [0.5.0] - 2026-12-21

### 新增
- 悬停提示的消耗里加了「缓存命中」蓝色标签：缓存读 ÷ 全部输入（普通输入 + 缓存读 + 缓存写）。正在运行的每个任务和已结束的合计各算一个。
- Claude 的缓存读和缓存写分开记（以前合在一起），拆分小字里分别显示。

## [0.4.1] - 2026-12-21

### 修复
- 悬停提示窗只出现一次：提示窗隐藏后页面里的 `requestAnimationFrame` 不再触发，量不到尺寸就一直不显示。改成同步量尺寸，并关掉提示窗的后台节流。
- 工具条上「xx:xx 更新」的系统提示会盖住球的提示，已去掉，更新时间改写在提示窗右上角。

## [0.4.0] - 2026-12-21

### 改进
- 悬停提示改成自绘的小窗口（系统提示不能上色），排版更清楚：
  - 运行时间用黄色高亮，消耗用绿色高亮，输入 / 缓存 / 输出放在后面的小字里。
  - 「过去 1 小时结束」的消耗合并成一行（合计运行时长 + 合计消耗），下面每个任务只占一行：标题 · 运行时长 · 多久前结束。
- 提示窗贴在球的下方，放不下就放在上方，不抢焦点、不挡鼠标。

## [0.3.0] - 2026-12-21

### 新增
- 悬停任务列表分成两段：「正在运行」和「过去 1 小时结束」，各最多列 6 条。
- 每条写运行了多久（正在运行的写「已运行」，结束的写「运行 X 分钟 · Y 分钟前结束」）和 token 消耗（合计，以及输入 / 缓存 / 输出）。子任务的消耗合进主任务。
- 消耗按字节偏移增量读取，结果缓存在 `task_usage_cache.json`，只保留最近 1 天用到的条目。

### 修复
- Windows 上正在写入的日志文件，修改时间会停在打开那一刻，导致任务被误判为早已结束、时长算短。现在以日志记录里的时间为准。

## [0.2.1] - 2026-12-21

### 修复
- 后台任务：`codex exec` 跑长命令时会十几分钟不写会话日志，之前因此被当成已结束而不显示。现在会核对正在运行的 codex 进程，日志文件的启动时间能对上活着的进程就算正在跑。

## [0.2.0] - 2026-12-21

### 新增
- **悬停看后台任务**：鼠标停在球上，会列出这家正在跑的后台任务（5 分钟内还有动静），已经写完的不显示。每条显示任务第一句、来源（命令行 / 桌面）、工作目录和模型，同一任务的子任务合成一行。
  - 数据来源：Claude Code、Codex（只扫今天和昨天）、Antigravity 的本机会话日志。
  - OpenAI $ 球显示 `~/.agent_profiles/codex*` 这类 API key 配置下的 Codex 任务。
  - Claude $ 球显示 ⚙ 里填的「API 脚本任务日志目录」中的任务。
  - 低优先级子进程每分钟扫一次，只读最近文件的头尾。
- **用量报告**：每 24 小时自动生成一份本地 HTML 报告，工具栏 ▤ 打开，托盘菜单可以生成最近 24 小时 / 7 天 / 30 天的报告。
  - 按平台、账号、计费方式和模型统计活跃时长（估算）、调用次数，token 分为普通输入、缓存读、缓存写、输出、合计。
  - 订阅额度消耗遇到重置分段累加（例：90% → 重置 → 60% 记为 150%），报告注明记录覆盖率。
  - API 花费来自官方报表（需要管理员 key）。
  - 历史按天存文件，2 天后压缩，40 天后删除，报告最多保留 60 份。
- **Antigravity token 统计**：读取 `brain/*/.system_generated/logs/transcript.jsonl` 里的 `PLANNER_RESPONSE`，支持 IDE、CLI 和多账号配置，首次回溯 40 天。
- **Claude 登录自动保活**（可选，默认关闭）：本机登录过期时，让官方 `claude` 命令跑一句最小请求，由它自己刷新登录，每小时最多一次。悬浮窗本身仍然不读写令牌。
- Claude $ / OpenAI $ 球右上角加 ↗ 按钮，直接打开官方账单页。

### 改进
- Claude 球：读取失败或登录过期时继续显示上次的数据，悬停写明数据时间，不再只显示「!」。用量接口两次真实查询至少间隔 4 分钟，遇到 429 先退避再查。
- Codex 球：检测到 `~/.codex` 是 API key 登录时，直接提示运行 `codex login` 选择 ChatGPT 登录。
- 管理员 key 按前缀自动归位（`sk-admin-` 归 OpenAI，`sk-ant-admin` 归 Anthropic），填错格子也能查。
- 「每小时用量」按账号分开记录，切换账号不会算出虚假的暴涨。

## [0.1.0] - 2026-12-19

### 新增
- 首个公开版本：Windows 上的只读额度悬浮球，覆盖 Claude、Codex、Antigravity（多账号）、Muse（手动）以及 OpenAI / Claude API 余额。
- 只读原则：不刷新、不写回任何令牌或凭据；管理员 key 用 Windows 加密存储。

---

## [0.6.0] - 2026-12-23 (English)

### Added
- Grok Build ball: read-only weekly (or monthly) used %, reset time, plan name and prepaid balance. Usage is fetched by the official `grok` CLI (ACP `_x.ai/billing`); fallback reads `~/.grok/auth.json` and only talks to xAI's own endpoint. Cached for 5 minutes.
- When no percentage is returned the ball shows "?" and the tooltip says unknown — never 0%.
- Hovering the Grok ball lists running and recently finished Grok tasks:
  - CLI sessions (`~/.grok/sessions/`): title, folder, model, duration, tokens.
  - New background runs (`~/.grok/agent-host/`, one daemon per run): running while the daemon is alive; tokens summed from the run log (may be slightly low on long runs, labelled).
  - Desktop app sessions: title and duration only; tokens are not stored locally, shown as unavailable.

## [0.5.0] - 2026-12-21 (English)

### Added
- A blue "cache hit" chip in the tooltip's token use: cache reads ÷ all input (plain input + cache reads + cache writes), for each running task and for the finished-tasks total.
- Claude cache reads and cache writes are now counted separately and shown in the breakdown.

## [0.4.1] - 2026-12-21 (English)

### Fixed
- The hover tooltip showed only once: `requestAnimationFrame` doesn't fire in the hidden tooltip window, so it never got its size again. It now measures synchronously, with background throttling off.
- The bar's native "updated at" tooltip covered the ball tooltip; it's gone, and the update time now sits in the tooltip's top-right corner.

## [0.4.0] - 2026-12-21 (English)

### Changed
- The hover tooltip is now a small custom window (native tooltips can't be coloured), with a cleaner layout:
  - Run time is highlighted in amber and token use in green; the input / cache / output split follows in small text.
  - Finished-in-the-last-hour tasks get one merged line (total run time + total token use), then one line per task: title · run time · ended how long ago.
- The tooltip sits below the ball, or above it if there is no room, and never takes focus or blocks the mouse.

## [0.3.0] - 2026-12-21 (English)

### Added
- The hover task list is split into "running" and "finished in the last hour", up to 6 entries each.
- Each entry shows how long it ran ("running for" / "ran X min · ended Y min ago") and its token use (total, plus input / cache / output). Sub-session usage is added to the parent task.
- Usage is read incrementally by byte offset and cached in `task_usage_cache.json`, keeping only entries used in the last day.

### Fixed
- On Windows, a log file that is still open keeps the modification time from when it was opened, so tasks looked finished long ago with too-short durations. Times now come from the records inside the log.

## [0.2.1] - 2026-12-21 (English)

### Fixed
- Background tasks: `codex exec` can go quiet in its session log for many minutes during long commands, so it was wrongly hidden as finished. Sessions whose start time matches a live codex process now count as running.

## [0.2.0] - 2026-12-21 (English)

### Added
- **Background tasks on hover**: each ball lists that tool's running sessions (activity in the last 5 minutes); finished ones are hidden. Each entry shows the first line of the task, how it was started (CLI / desktop), working folder and model; sub-sessions of one task are merged.
  - Sources: local session logs of Claude Code, Codex (today and yesterday only) and Antigravity.
  - The OpenAI $ ball shows Codex tasks from API-key profiles (`~/.agent_profiles/codex*`).
  - The Claude $ ball shows tasks from the optional "API script log folders" set in ⚙.
  - A low-priority child process scans once a minute and reads only the head and tail of recent files.
- **Usage reports**: a local HTML report every 24 hours (▤ button), plus on-demand 24 h / 7 d / 30 d reports from the tray menu.
  - Per platform, account, billing type and model: active time (estimated), calls, and tokens split into input, cache read, cache write, output and total.
  - Subscription quota is summed across resets (e.g. 90% → reset → 60% counts as 150%), with record coverage shown.
  - API spend from the official cost reports (admin key required).
  - History is stored in day files, gzipped after 2 days and deleted after 40; at most 60 reports are kept.
- **Antigravity tokens** from `PLANNER_RESPONSE` steps in `brain/*/.system_generated/logs/transcript.jsonl` (IDE, CLI and multi-profile), with a 40-day backfill.
- **Optional Claude login keep-alive** (off by default): when the local login has expired, the official `claude` CLI runs one tiny request and refreshes its own login, at most once an hour. The widget itself still never reads or writes tokens.
- ↗ button on the Claude $ / OpenAI $ balls opens the official billing page.

### Changed
- Claude ball keeps showing the last data (with its age) when a read fails or the login has expired, instead of just "!". Live usage calls are at least 4 minutes apart and back off on 429.
- Codex ball explains when `~/.codex` is logged in with an API key and how to switch back to ChatGPT login.
- Admin keys are routed by prefix (`sk-admin-` → OpenAI, `sk-ant-admin` → Anthropic).
- Per-hour usage history is kept per account, so switching accounts no longer shows a fake spike.

## [0.1.0] - 2026-12-19 (English)

### Added
- First public release: read-only quota floating balls for Windows covering Claude, Codex, Antigravity (multi-profile), Muse (manual) and OpenAI / Claude API balances.
- Read-only by design: never refreshes or writes back tokens or credentials; admin keys are stored with Windows encryption.

[0.5.0]: https://github.com/yumumuaaa/agent-quota-widget/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/yumumuaaa/agent-quota-widget/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/yumumuaaa/agent-quota-widget/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/yumumuaaa/agent-quota-widget/compare/v0.2.1...v0.3.0
[0.2.1]: https://github.com/yumumuaaa/agent-quota-widget/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/yumumuaaa/agent-quota-widget/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/yumumuaaa/agent-quota-widget/releases/tag/v0.1.0
