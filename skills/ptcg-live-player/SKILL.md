---
name: ptcg-live-player
description: Play Pokémon TCG Live matches (Test Deck or private Quaxly.Party rooms) through the ptcg_live_* MCP tools backed by Quaxly.McpBridge. Use when the user asks to check decks, start a Test Deck match, inspect board state, look up card text, or play turns in PTCG Live.
---

# PTCG Live MCP Player

Use the `ptcg-live` MCP server tools (`ptcg_live_*`) to interact directly with the running Pokémon TCG Live desktop client (`Quaxly.McpBridge`).

## Typical Workflow

1. **Check client readiness**:
   - Call `ptcg_live_status` and confirm `ok: true`.
   - Wait for `inLobby: true` before starting a match from the lobby, or proceed directly if `inMatch: true`.
2. **List / select / start a match**:
   - Call `ptcg_live_get_decks` to inspect available decks (`id`, `name`, `size`, `validStandard`, `previewCards`). Before starting a match with an unfamiliar deck, call `ptcg_live_get_decks(deck_id=..., include_cards=true)` once to review the full 60-card list.
   - Optionally call `ptcg_live_select_deck`, or directly start an offline match via `ptcg_live_start_test_deck`, or queue for an online Ranked/Casual match via `ptcg_live_start_ranked_match` with `deck_id` or `deck_name`.
   - Call `ptcg_live_wait_for_turn` to wait until the match loads and reaches the first actionable prompt.
3. **Play turns**:
   - Start with `ptcg_live_wait_for_turn` to wait for the first actionable main phase or `pendingSelection` prompt. It returns compact board state (short IDs `e1`/`a1` and `PRIVATE*` for face-down prizes, aggregated `discard`/`lostZone` counts, omitted empty/default fields; `self.hand` uses compact strings `"eN:CardName"` with `[cardSourceId]` appended only for Pokémon; `effects`/`playerEffects` use compact strings `"[P|N] Source: Type Val (Duration)"` where `[P]` = positive/beneficial to that Pokémon or player (e.g. `ModifyHP 100`, `ModifyRetreat 2`, `ModifyDamage 30`), `[N]` = negative/restrictive (e.g. `SpecialConditionEffect Confused`, `BlockCardActions`, or `playerEffects` item/once-per-turn locks like `Itchy Pollen` / `Flip the Script`), `Val` is an unsigned magnitude, and default `UntilCanceled` is omitted) plus unseen single-line `newEvents` (opponent/system events plus whitelisted self draws, prizes, coin flips, and reveals).
   - **Section- & bench-level delta snapshots**: Within the same turn, `state` may include `delta: true` where unchanged non-empty sections (`stadium`, `opponent`, `self.active`, `self.bench`, `self.hand`, `self.discard`, `self.lostZone`) are marked `"<no-change>"` (omitted if still empty, `null` if newly cleared), and when a bench partially changes, unchanged individual bench Pokémon collapse to `{ entityId, cardName, delta: "<no-change>" }`. Full snapshots omit `delta` and automatically refresh on turn/phase boundaries, opponent/system events, every 5th step (`MAX_CONSECUTIVE_DELTAS = 4`), or via explicit `ptcg_live_get_state`.
   - Pokemon `actions` are compact signature strings (plus dynamic `hp`/`baseHp` and `retreatCost`/`baseRetreatCost` when modified):
     - Attacks: `"Rampaging Thunder {R}{L}{L}{C} 250* (->300) [a4]"` (`*` = attack has extra effect text; `(->...)` and `previewDamage` appear when live preview damage differs from printed; opponent Pokemon omit `[aN]` and `(->...)`).
     - Abilities (never carry `*`): `"[Ability] Trade [a11]"`, `"[Passive] ..."`, `"[Triggered] ..."`.
   - Use `ptcg_live_get_actions` whenever you need to re-enumerate legal main-phase actions (`attach`/`evolve` aggregate valid targets into `targetIds: [...]`).
   - Use `ptcg_live_get_card_info` (`card_source_ids` or `card_names`) whenever you need exact card text, attack conditions, or ability rules.
   - Execute actions **serially** via `ptcg_live_take_action` (defaults to `wait: true`, waiting for state progression and returning the next actionable state or lightweight `{ mode: "selection", pendingSelection }`). For deterministic non-branching sequences (e.g. `place` + `attach` + `evolve` + `place` to `BoardStadium`), use `batch: [...]` to execute them in one tool call (it automatically stops early if a selection prompt opens; note that evolving changes the target Pokemon's `entityId` to the evolution card's `entityId`, so attach before evolving or target the evolution card's ID):
     - Main phase: `place` (`entityId` + `targetPos`, including `BoardStadium` for Stadiums), `attach`/`evolve` (`entityId` + `targetEntityId` from `targetIds`), `use`/`attack` (`entityId` + `actionGuid`), `retreat`, `endTurn`, `concede`.
     - Selection prompts (`type: "selection"`):
       - `TextSelection` / `ActionSelection` / `MulliganConfirm`: pass `selectedIndex` (`0` for `MulliganConfirm` Done).
       - `EntitySelection`: pass `entityIds` (or `groupSelections: [{ groupIndex, entityIds }]`). Pass `entityIds: []` for `revealOnly: true`.
       - `ReparentSelection`: pass `transfers: [{ entityId, targetEntityId }]`.
       - `DamageSelection`: pass `damage: [{ entityId, newDamageCounters }]`.
       - Fallback: `auto: true`.
   - Call `ptcg_live_get_events` if you want to inspect incremental battle log events explicitly.

## Gameplay & Decision Discipline

- **Prize Mapping**: Every turn, count remaining Prizes and turns-to-win for both sides (`Single-prizer` = 1, `Pokémon ex` / `Tera ex` = 2, `Mega Evolution Pokémon ex` = 3). Prioritize lines that close out the game in the fewest attacks or deny opponent's 2/3-prize KO targets.
- **Sequencing**: Thin the deck and gather free information (`Ultra Ball`, `Buddy-Buddy Poffin`, `Poké Pad`) *before* drawing (`Lillie's Determination`, `Trade`). Activate draw/search Abilities before committing your Supporter, Energy attachment, or Retreat. Never put branching draw or search actions inside a `batch`.
- **Fair Prize Awareness**: During your first deck search, scan `available` + `unavailable` to spot whether key 1-ofs (ACE SPEC, Stadium, pivot/draw Pokémon) are prized, and adapt your line without using any external prize-check helper.
- **Card Text & Rules Verification**: Always call `ptcg_live_get_card_info` before relying on an unfamiliar `*` attack or `[Passive]`/`[Triggered]` ability. For edge-case rules (damage calculation order, Pokémon Checkup, Legendary Stadiums, Mega Evolution ex, Expanded mechanics), consult [references/index.md](references/index.md) and read only the needed file.
- **Conceding**: Play matches out by default. Only call `ptcg_live_take_action({ type: "concede" })` when explicitly permitted by the user or when the opponent has guaranteed lethal on board and you have zero outs in hand/deck.
- **Self-Learning Match Notes**: After a match (or before playing a deck you have notes for), you may optionally check or append brief, high-signal takeaways to `ptcg-notes/` in the active workspace (e.g. `ptcg-notes/lessons.md` or `ptcg-notes/<deck-slug>.md`)—recording costly misplays, non-obvious card interactions, or winning lines worth reusing. Keep notes ultra-concise and skip trivial/routine matches.
