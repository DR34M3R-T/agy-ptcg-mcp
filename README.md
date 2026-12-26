# agy-ptcg-mcp

独立自包含的 Antigravity 插件，内置 20 个 `ptcg_live_*` MCP 工具（对接 `Quaxly.McpBridge`）与 `ptcg-live-player` 技能，无需依赖 `mcp-server`。

## 暴露的 20 个 MCP 工具
- **状态与事件**：`ptcg_live_status`、`ptcg_live_get_state`、`ptcg_live_get_events`、`ptcg_live_get_actions`
- **对局执行与等待**：`ptcg_live_take_action`（支持 `batch` 串行批执行与 `wait: true` 状态推进等待）、`ptcg_live_wait_for_turn`（终局抓完战报后自动回大厅，开局/终局自动附带跨会话笔记或复盘提醒）、`ptcg_live_return_to_lobby`（手动回大厅兜底）
- **跨会话经验库**：`ptcg_live_list_notes`、`ptcg_live_read_notes`、`ptcg_live_write_notes`、`ptcg_live_delete_notes`（用户级自由 Markdown 目录 `~/.agy-ptcg-mcp/notes/`，支持 `PTCG_NOTES_DIR` 覆盖，不限结构、鼓励随认知加深修正或删除旧结论）
- **卡组编辑与收藏**：`ptcg_live_search_collection`、`ptcg_live_create_deck`、`ptcg_live_update_deck`、`ptcg_live_delete_deck`（绝不自动合卡，保存后返回缺卡清单与校验结果）
- **卡组、匹配与查卡**：`ptcg_live_get_decks`、`ptcg_live_select_deck`、`ptcg_live_start_test_deck`、`ptcg_live_start_ranked_match`、`ptcg_live_get_card_info`

## 核心特性
- **紧凑协议**：短 ID（`e1`/`a1`）、宝可梦单行签名（`"AttackName {Cost} Dmg* (->Preview) [aN]"` / `"[Ability] Name [aN]"`）、实时有效 `hp`/`retreatCost`（含 `baseHp`/`baseRetreatCost`）与攻击/`ActionSelection` 实时 `previewDamage`、手牌紧凑字符串（`"eN:CardName"` / `"eN:PokemonName [cardSourceId]"`）、紧凑状态字符串（`"[P|N] Source: Type Val (Duration)"`，`[P]`/`[N]` 标明正负极性，`Val` 为无符号数值，异常状态如 `Poisoned 10`/`Burned 20`/`Confused 30`）、聚合 `discard`/`lostZone`/`targetIds`。
- **自动回大厅、跨会话经验库与卡组编辑**：终局抓完战报后自动回大厅并保留 `ptcg_live_return_to_lobby` 手动兜底；用户级自由 Markdown 经验库（`~/.agy-ptcg-mcp/notes/`，`PTCG_NOTES_DIR` 可覆盖）支持开局内联加载、对局中按 `otherKeys` 查对手原型与终局中文 `postMatchReflection` 复盘（含 IO 异常隔离）；卡组增/删/改与收藏查询统一返回 `playableModes`（`{ validRule, friendMatch, testDeck }`）与 `missingCards`，绝不自动合卡。
- **区块级 + 备战区单卡级增量**：同回合内连续动作带 `delta: true` 与 `"<no-change>"`；备战区部分变动时未变动的宝可梦折叠为 `{ entityId, cardName, delta: "<no-change>" }`；轻量 `pendingSelection` 不推进 `deltaAnchor`，避免吞掉后续状态变更。
- **稳健等待与完整覆盖**：`ptcg_live_wait_for_turn` 与交出回合类动作（`endTurn`/`attack`/`selection`）默认 `120s` 超时（回合内动作 `60s`）并带 3 秒主循环宽限期；加宽 `batch` 进化缓冲延迟；支持 `BoardStadium`、`MulliganConfirm`、`ReparentSelection`、`DamageSelection`（含原生本地化 `prompt`）、牌库检索及即时事件白名单。

## 构建与本地链接

```powershell
cd <path-to-agy-ptcg-mcp>
npm install
npm run build
cmd /c mklink /J "$env:USERPROFILE\.gemini\config\plugins\agy-ptcg-mcp" "$(Get-Location)"
```

前置运行环境：Pokémon TCG Live + `Quaxly.McpBridge`（默认监听 `http://127.0.0.1:27182`，可通过 `QUAXLY_MCP_URL` 覆盖）。
