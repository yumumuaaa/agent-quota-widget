# Agent Quota Widget · AI 额度悬浮球

![screenshot](docs/screenshot.png)

[中文](#中文) · [English](#english)

---

## 中文

Windows 桌面上的一排小球，一眼看完各家 AI 编程助手还剩多少额度。置顶、无边框、可拖动，2 分钟自动刷新，✕ 收到托盘。

- 每个来源一个球，颜色取自它的 logo 色，球心是**剩余百分比**（取最紧的那个窗口），剩 10% 以下圆环变红。
- 鼠标悬停显示每个窗口的剩余量、重置倒计时和**每小时用量**（本地自己记录推算）。
- API 余额球右上角有 ↗，一键打开对应官方账单页。

| 球 | 数据来源 |
|---|---|
| Claude | 本机 `~/.claude/.credentials.json`（Claude Code 订阅登录），只发往 `api.anthropic.com` 查用量 |
| Codex | 本机 `codex app-server` 的 `account/rateLimits/read`（`CODEX_HOME`，默认 `~/.codex`） |
| Antigravity | `agy usage --json`；支持多账号（见下）；没有 agy 时问本机 IDE language server（只连 `127.0.0.1`） |
| Grok Build | 官方 `grok` 命令行（ACP `_x.ai/billing`）；备选只读 `~/.grok/auth.json` 只发给 xAI 自己的地址。没给百分比时显示「?」/「未知」，不当成 0%。需要先装命令行并 `grok login`（桌面版的登录绑定设备，外部读不了） |
| Muse | 手动：在 ⚙ 设置里填已用 % 和重置时间 |
| OpenAI / Claude API | 手动填总额、余额、到期日；可选填组织 Admin Key，自动查本月花费，剩余 = 总额 − 花费 |

### 只读原则

- **只读，绝不刷新或写回任何登录令牌。** 令牌过期就显示“等官方客户端自己刷新”，不会和 Claude Code / Codex 抢着换令牌把你挤下线。
- 令牌只发往各自的官方域名，没有遥测，没有第三方服务器，不打印、不记录 key。
- Admin Key 用 Windows DPAPI（Electron `safeStorage`）加密后才落盘。
- Claude 用量接口限频较严：两次真实查询至少隔 4 分钟，结果缓存在本地；被限流时显示上次的数据并退避。

### 悬停看后台任务

鼠标停在球上，除了额度，还会分两段列出这家的后台任务：正在运行的，和过去 1 小时结束的，每条带运行时长和 token 消耗：任务第一句、来源（命令行 / 桌面 / 子任务合并计数）、工作目录、模型。数据来自本机会话日志的文件头尾，低优先级子进程每分钟扫一次：

- Claude：`~/.claude/projects`；Codex：`CODEX_HOME/sessions`（只看今天和昨天）；Antigravity：各 `brain/*/…/transcript.jsonl`
- Grok：命令行 `~/.grok/sessions/`、新版后台运行 `~/.grok/agent-host/`（后台进程活着算正在跑，token 从运行日志累加，长任务可能略少）、桌面版 `~/.grok/agent-host-daemon/`（只有标题和时长，没有 token）
- OpenAI $ 球：`~/.agent_profiles/codex*` 这类 API key 配置下的 Codex 任务
- Claude $ 球：⚙ 里填的「API 脚本任务日志目录」（每次会话一份 .md/.jsonl，标题取「## 任务」下第一行）。直接调 API 的脚本本机没有统一记录，不写日志就看不到。

### 24 小时日报

每 24 小时自动生成一份 HTML 报告（工具栏 ▤ 打开最新一份；托盘菜单可立即生成最近 24 小时 / 7 天 / 30 天），内容：

- **按模型**：活跃时长（同一模型两次调用隔 ≤5 分钟算连续）、调用次数、输入 / 缓存读 / 缓存写 / 输出 token。数据来自本机会话日志：Claude Code（`~/.claude/projects`）、Codex（`CODEX_HOME/sessions`、`~/.agent_profiles/codex*/sessions`）、Antigravity（`~/.gemini/antigravity{,-cli}/brain/*/.system_generated/logs/transcript.jsonl` 的 `PLANNER_RESPONSE`，含各 `agyN` 配置；统计口径参考 [agy-token-stats](https://github.com/vikrant82/agy-token-stats)）。只读、增量扫描、按记录 id 去重，放在低优先级子进程里跑；第一次回溯 40 天。
- **订阅额度消耗**：悬浮窗每轮记录的已用 %，按平台、账号、窗口分开。每次重置（官方重置、重置卡、换套餐）另起一段，各段相加，重置前的消耗不丢：上午用 90%、中午重置、下午用 60%，记 150%。附记录覆盖率，悬浮窗没开的时段会标出来。
- **API 花费**：有 OpenAI / Anthropic 管理员 key 时查官方花费报表。
- 没有的：Muse 没有本地 token 日志；Claude 网页/桌面聊天不写本机日志；Antigravity IDE 会话分不出是哪个 Google 账号。

这份长期记录和悬浮球上实时的“每小时用量”（只留 3 小时）是两套数据，互不影响。token 和额度记录按天存，两天前 gzip 归档，40 天后删除；报告保留最近 60 份，存在 `%APPDATA%\Agent Quota Widget\reports\`。估算值（活跃时长、按天汇总的 API 花费）会标明，拿不到的标“不可用”。

### 运行

需要 Windows、Node.js 18+。

```bat
npm install
npm start
```

或者双击 `start_widget.vbs`（无控制台窗口）。打包 exe：`npm run dist`，产物在 `dist\`（未签名）。

### 配置

- **Claude**：先用 `claude` 命令登录订阅账号。
- **Codex**：`codex login` 选 ChatGPT 账号登录（API key 登录看不到订阅额度）。
- **Antigravity 多账号**：每个账号一个独立目录 `~/.agent_profiles/agy1`、`agy2`…（可用环境变量 `AGENT_PROFILES_DIR` 改根目录）。登录：
  ```bat
  powershell -ExecutionPolicy Bypass -File scripts\login_agy.ps1 1
  ```
- **API 余额 / Muse**：点 ⚙ 填写。
  - OpenAI Admin Key：`sk-admin-…`，查 `GET /v1/organization/costs`
  - Anthropic Admin Key：`sk-ant-admin01-…`，查 `GET /v1/organizations/cost_report`（个人组织可能没有 Admin Key，没有就手动填余额）
  - 填错格子会按前缀自动归位。

设置、每小时用量记录和缓存存在 `%APPDATA%\Agent Quota Widget\`。

### 测试

```bat
npm test
```

---

## English

A row of small floating balls on the Windows desktop showing how much quota your AI coding assistants have left. Always on top, frameless, draggable, refreshes every 2 minutes, ✕ hides it to the tray.

- One ball per source in its logo colour; the centre shows the **remaining %** of the tightest window, and the ring turns red under 10%.
- Hover for every window's remaining %, reset countdown and **usage per hour** (estimated from local history).
- API balance balls have a ↗ button that opens the official billing page.

| Ball | Source |
|---|---|
| Claude | Local `~/.claude/.credentials.json` (Claude Code subscription login), sent only to `api.anthropic.com` |
| Codex | Local `codex app-server` → `account/rateLimits/read` (`CODEX_HOME`, default `~/.codex`) |
| Antigravity | `agy usage --json`, multi-account (below); falls back to the local IDE language server on `127.0.0.1` |
| Grok Build | Official `grok` CLI (ACP `_x.ai/billing`); fallback reads `~/.grok/auth.json` read-only and talks only to xAI. Shows "?" / unknown, never 0%, when no percentage is returned. Install the CLI and run `grok login` first (the desktop app's login is device-bound) |
| Muse | Manual: enter used % and reset time in ⚙ |
| OpenAI / Claude API | Manual grant / balance / expiry; optional org Admin Key to fetch this month's spend (remaining = grant − spend) |

### Read-only by design

- **Never refreshes or writes back any login token.** If a token has expired, the ball waits for the official client to refresh it, so it never logs you out of Claude Code or Codex.
- Tokens go only to each vendor's official domain. No telemetry, no third-party servers, keys are never printed or logged.
- Admin keys are encrypted with Windows DPAPI (Electron `safeStorage`) before being written to disk.
- The Claude usage endpoint is strictly rate-limited: live calls are at least 4 minutes apart and cached; on HTTP 429 it shows the last result and backs off.

### Background tasks on hover

Hovering a ball also lists that tool's background tasks in two groups, running and finished in the last hour, each with its run time and token use: the first line of the task, how it was started (CLI / desktop, sub-sessions merged), working folder and model. A low-priority child process reads only the head and tail of recent local session logs once a minute (Claude `~/.claude/projects`, Codex `CODEX_HOME/sessions` for today and yesterday, Antigravity `brain/*/…/transcript.jsonl`, Grok `~/.grok/sessions/` and `~/.grok/agent-host/` — running while the run's daemon is alive, tokens summed from its log and possibly slightly low — plus Grok desktop sessions with title and duration only). The OpenAI $ ball shows Codex tasks from API-key profiles (`~/.agent_profiles/codex*`); the Claude $ ball shows sessions from the optional "API script log folders" set in ⚙. Raw API calls from your own scripts are invisible unless they write such logs.

### Daily report

Every 24 hours an HTML report is written (▤ opens the latest; the tray menu builds 24 h / 7 day / 30 day reports on demand):

- **Per model**: active time (calls ≤5 min apart count as continuous), calls, input / cache-read / cache-write / output tokens, read-only and incrementally from local Claude Code (`~/.claude/projects`) and Codex (`CODEX_HOME/sessions`, `~/.agent_profiles/codex*/sessions`) session logs plus Antigravity (`PLANNER_RESPONSE` steps in `~/.gemini/antigravity{,-cli}/brain/*/.system_generated/logs/transcript.jsonl`, including `agyN` profiles; counting follows [agy-token-stats](https://github.com/vikrant82/agy-token-stats)), deduplicated by record id, in a low-priority child process; the first scan goes back 40 days.
- **Subscription quota used**: per platform, account and window, from the used % recorded every refresh. Each reset (scheduled, reset card, plan change) starts a new segment and segments are added, so 90% before a midday reset plus 60% after counts as 150%. Coverage shows when the widget was not running.
- **API spend**: from the official cost reports when an admin key is set.
- Not covered: Muse has no local token logs; Claude web/desktop chat writes no local logs; Antigravity IDE sessions don't record which Google account was used.

This long-term log is separate from the live per-hour rate on the balls (3 h only). Token and quota logs are stored per day, gzipped after 2 days and deleted after 40; the last 60 reports are kept in `%APPDATA%\Agent Quota Widget\reports\`. Estimates are labelled, and data that cannot be obtained is shown as unavailable.

### Run

Requires Windows and Node.js 18+.

```bat
npm install
npm start
```

Or double-click `start_widget.vbs` (no console window). Build an exe with `npm run dist` (output in `dist\`, unsigned).

### Setup

- **Claude**: log in with the `claude` CLI using your subscription.
- **Codex**: `codex login` with a ChatGPT account (API-key login has no subscription quota).
- **Antigravity, several accounts**: one folder per account, `~/.agent_profiles/agy1`, `agy2`, … (override the root with `AGENT_PROFILES_DIR`). Log in with:
  ```bat
  powershell -ExecutionPolicy Bypass -File scripts\login_agy.ps1 1
  ```
- **API balance / Muse**: click ⚙.
  - OpenAI Admin Key `sk-admin-…` → `GET /v1/organization/costs`
  - Anthropic Admin Key `sk-ant-admin01-…` → `GET /v1/organizations/cost_report` (may be unavailable for individual orgs; enter the balance by hand then)
  - A key pasted into the wrong slot is routed by its prefix.

Settings, per-hour history and caches live in `%APPDATA%\Agent Quota Widget\`.

### Test

```bat
npm test
```

---

## 更新日志 / Changelog

见 / See [CHANGELOG.md](CHANGELOG.md).

## License / Acknowledgements

MIT, see [LICENSE](LICENSE). Provider logic for Claude / Codex / Antigravity was informed by
[CCMKCCMK/agent-usage-widget](https://github.com/CCMKCCMK/agent-usage-widget) (MIT, Copyright (c) 2026 Wenchang Chai); this project is a reimplementation.

Not affiliated with Anthropic, OpenAI, Google or any other vendor. The endpoints used are undocumented client endpoints and may change.
