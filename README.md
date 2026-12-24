# agy-ptcg-mcp

独立自包含的 Antigravity 插件，内置 11 个 `ptcg_live_*` MCP 工具（对接 `Quaxly.McpBridge`）与 `ptcg-live-player` 技能，无需依赖 `mcp-server`。

## 暴露的 11 个 MCP 工具
- **状态与事件**：`ptcg_live_status`、`ptcg_live_get_state`、`ptcg_live_get_events`、`ptcg_live_get_actions`
- **对局执行与等待**：`ptcg_live_take_action`（支持 `batch` 串行批执行与 `wait: true` 状态推进等待）、`ptcg_live_wait_for_turn`
- **卡组、匹配与查卡**：`ptcg_live_get_decks`、`ptcg_live_select_deck`、`ptcg_live_start_test_deck`、`ptcg_live_start_ranked_match`、`ptcg_live_get_card_info`

## 核心特性
- **紧凑协议**：短 ID（`e1`/`a1`）、宝可梦单行签名（`"AttackName {Cost} Dmg* [aN]"` / `"[Ability] Name [aN]"`）、手牌去 `tag`（仅宝可梦保留 `cardSourceId`）、聚合 `discard`/`lostZone`/`targetIds`。
- **回合内区块级增量**：同回合内连续动作带 `delta: true` 与 `"<no-change>"`（每 5 步及换回合/对手或系统事件/显式 `ptcg_live_get_state` 自动刷新全量快照）。
- **完整覆盖**：支持 `BoardStadium`、`MulliganConfirm`、`ReparentSelection`、`DamageSelection`、牌库检索及我方抽牌/奖赏/翻币/揭示即时事件白名单。

## 构建与本地链接

```powershell
cd <path-to-agy-ptcg-mcp>
npm install
npm run build
cmd /c mklink /J "$env:USERPROFILE\.gemini\config\plugins\agy-ptcg-mcp" "$(Get-Location)"
```

前置运行环境：Pokémon TCG Live + `Quaxly.McpBridge`（默认监听 `http://127.0.0.1:27182`，可通过 `QUAXLY_MCP_URL` 覆盖）。
