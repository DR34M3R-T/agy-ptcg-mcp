# Changelog

All notable changes to `agy-ptcg-mcp` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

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
