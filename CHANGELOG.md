# Changelog

All notable changes to `agy-ptcg-mcp` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.1] - 2026-12-26

### Changed
- 工具 Schema（`ptcg_live_get_state`、`ptcg_live_take_action`、`ptcg_live_wait_for_turn`）与 `SKILL.md`、`README.md` 同步更新 `effects` / `playerEffects` 极性前缀 `[P|N]` 与无符号数值 `Val` 说明（配套 `Quaxly.McpBridge v0.2.1`）。

## [0.2.0] - 2026-12-26

### Added
- 新增备战区单卡级增量折叠（`applyBenchItemDelta`）：当 `self.bench` 或 `opponent.bench` 部分变动时，未变动的单只宝可梦自动折叠为 `{ entityId, cardName, delta: "<no-change>" }`。
- 工具 Schema 与 `SKILL.md` 同步支持 `baseHp`/`baseRetreatCost`、`(->Preview)` / `previewDamage`、紧凑 `self.hand` 字符串及紧凑 `effects`/`playerEffects` 字符串格式（配套 `Quaxly.McpBridge v0.2.0`）。

### Changed
- `ptcg_live_wait_for_turn` 与交出回合类 `ptcg_live_take_action`（`endTurn` / `attack` / `selection`）默认 `timeout_ms` 放宽至 `120000`（回合内动作保持 `60000`），并在主循环超时边界增加 `3000ms` 动画宽限期（复用 `hasProgressed` 与 `isSetupPhase` 判定）。
- 适当放宽 `waitBetweenBatchSteps` 步骤间与 `evolve` 缓冲等待时间，降低客户端卡图错位概率。

### Fixed
- 修复返回轻量 `{ mode: "selection", pendingSelection }` 时提前推进 `deltaAnchor` 导致下一帧 `state` 吞掉状态变更的问题（拆出 `fetchRawLiveState`）。
- `hasNonSelfEvent` 同步兼容 `[T* OPP]` 与 `[T* AI]` 标签，确保对手事件触发时正常刷新全量快照。

## [0.1.0] - 2026-12-25

### Added
- 独立自包含 Antigravity 插件（含 `assets/logo.svg` 与 `scripts/launcher.mjs`），内置 11 个 `ptcg_live_*` MCP 工具对接 `Quaxly.McpBridge`。
- 完整工具集：`ptcg_live_status`、`ptcg_live_get_state`、`ptcg_live_get_events`、`ptcg_live_get_actions`、`ptcg_live_take_action`（支持 `batch` 串行批执行与状态推进等待）、`ptcg_live_wait_for_turn`、`ptcg_live_get_decks`（分页与卡表查看）、`ptcg_live_select_deck`、`ptcg_live_start_test_deck`、`ptcg_live_start_ranked_match`、`ptcg_live_get_card_info`。
- `ptcg-live-player` 技能及 2026 官方规则冷资料库（`references/index.md`、`rules-standard.md`、`rules-expanded.md`、`glossary.md`）与工作区自学习笔记指引。
- 回合内区块级增量快照（`delta: true` 与 `"<no-change>"`，每 5 步及关键边界自动刷新全量）。
- 零 token 成本的调试内存环形缓冲区，仅在游戏内按下 `F9`（检测到 `debugMarkCount` 递增）时将近期操作/异常记录刷入 `%TEMP%\agy-ptcg-mcp\debug-log.jsonl`。

### Fixed
- 修复 `hasProgressed` 中 `isOperationProcessing` 抢先短路 `hasSelection` 导致检索类弹窗超时的问题。
- 修复大厅等待进局时 `ptcg_live_wait_for_turn` 立即返回 `inMatch: false` 的问题，并适配 `setupReady` 等待状态。
