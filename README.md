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
| Muse | 手动：在 ⚙ 设置里填已用 % 和重置时间 |
| OpenAI / Claude API | 手动填总额、余额、到期日；可选填组织 Admin Key，自动查本月花费，剩余 = 总额 − 花费 |

### 只读原则

- **只读，绝不刷新或写回任何登录令牌。** 令牌过期就显示“等官方客户端自己刷新”，不会和 Claude Code / Codex 抢着换令牌把你挤下线。
- 令牌只发往各自的官方域名，没有遥测，没有第三方服务器，不打印、不记录 key。
- Admin Key 用 Windows DPAPI（Electron `safeStorage`）加密后才落盘。
- Claude 用量接口限频较严：两次真实查询至少隔 4 分钟，结果缓存在本地；被限流时显示上次的数据并退避。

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
| Muse | Manual: enter used % and reset time in ⚙ |
| OpenAI / Claude API | Manual grant / balance / expiry; optional org Admin Key to fetch this month's spend (remaining = grant − spend) |

### Read-only by design

- **Never refreshes or writes back any login token.** If a token has expired, the ball waits for the official client to refresh it, so it never logs you out of Claude Code or Codex.
- Tokens go only to each vendor's official domain. No telemetry, no third-party servers, keys are never printed or logged.
- Admin keys are encrypted with Windows DPAPI (Electron `safeStorage`) before being written to disk.
- The Claude usage endpoint is strictly rate-limited: live calls are at least 4 minutes apart and cached; on HTTP 429 it shows the last result and backs off.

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

## License / Acknowledgements

MIT, see [LICENSE](LICENSE). Provider logic for Claude / Codex / Antigravity was informed by
[CCMKCCMK/agent-usage-widget](https://github.com/CCMKCCMK/agent-usage-widget) (MIT, Copyright (c) 2026 Wenchang Chai); this project is a reimplementation.

Not affiliated with Anthropic, OpenAI, Google or any other vendor. The endpoints used are undocumented client endpoints and may change.
