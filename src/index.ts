import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  deleteNote,
  listNotes,
  readNotes,
  writeNote,
} from './notes-store';
import {
  createLiveDeck,
  deleteLiveDeck,
  getLiveActions,
  getLiveCardInfo,
  getLiveDecks,
  getLiveEvents,
  getLiveState,
  getLiveStatus,
  returnToLiveLobby,
  searchLiveCollection,
  selectLiveDeck,
  startLiveMatchmaking,
  startLiveTestDeck,
  takeLiveAction,
  updateLiveDeck,
  waitForLiveTurn,
} from './quaxly-client';

const server = new McpServer({
  name: 'ptcg-live',
  version: '0.2.1',
});

function ok(data: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(data) }],
  };
}

function registerTool<T extends Record<string, z.ZodTypeAny>>(
  name: string,
  description: string,
  schema: T,
  handler: (args: z.infer<z.ZodObject<T>>) => Promise<ReturnType<typeof ok>>
) {
  (server.tool as any)(name, description, schema, async (args: unknown) => {
    try {
      return await handler(args as z.infer<z.ZodObject<T>>);
    } catch (err: any) {
      return {
        isError: true,
        content: [{ type: 'text' as const, text: `Error: ${err?.message || String(err)}` }],
      };
    }
  });
}

registerTool(
  'ptcg_live_status',
  'Check whether the PTCG Live desktop client plugin (Quaxly.McpBridge) is running, returning ok, sceneName, inLobby, inMatch, and matchId.',
  {},
  async () => ok(await getLiveStatus())
);

registerTool(
  'ptcg_live_get_state',
  'Read a full compact snapshot of the live MatchBoard, pendingSelection, and unseen battle log events since the last cursor (always returns a full snapshot without delta:true; newEvents includes opponent/system events plus whitelisted self draws, prizes, coin flips, and reveals). Uses short IDs (e1/a1, PRIVATE* preserved), compact hand strings ("eN:CardName" or "eN:PokemonName [cardSourceId]"), compact effects strings ("[P|N] Source: Type Val (Duration)" where [P]=positive/beneficial to holder, [N]=negative/restrictive, unsigned Val magnitude, default UntilCanceled omitted), aggregated discard/lostZone counts ({ cardName: count }), omitted empty/default fields, live effective Pokemon hp/retreatCost (baseHp/baseRetreatCost included only when modified), and compact Pokemon action strings: "AttackName {Cost} Dmg* (->Preview) [aN]" (* = attack has effect text; (->Preview) = live client preview damage when modified), "[Ability] Name [aN]", "[Passive] Name", "[Triggered] Name".',
  {
    include_self_events: z
      .boolean()
      .default(false)
      .describe('Include all self actions in newEvents in addition to opponent/system and whitelisted self outcome events.'),
  },
  async ({ include_self_events }) => ok(await getLiveState({ includeSelfEvents: include_self_events }))
);

registerTool(
  'ptcg_live_get_events',
  'Read incremental structured battle log event objects from the PTCG Live desktop client (GetEventsSince; defaults to unseen opponent/system events since the last cursor).',
  {
    since_seq: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('Optional event sequence cursor to read from; defaults to the internal last-seen cursor.'),
    include_self_events: z
      .boolean()
      .default(false)
      .describe('Include self events in addition to opponent/system events.'),
  },
  async ({ since_seq, include_self_events }) =>
    ok(await getLiveEvents({ sinceSeq: since_seq, includeSelfEvents: include_self_events }))
);

registerTool(
  'ptcg_live_get_actions',
  'Enumerate legal main-phase actions or active selection prompt options in PTCG Live. Uses short IDs (e1/a1); attach and evolve actions aggregate valid targets into targetIds: [...], and attack actions include previewDamage when live preview damage differs from printed.',
  {},
  async () => ok(await getLiveActions())
);

const liveSingleActionSchema = z.object({
  type: z
    .enum(['place', 'attach', 'evolve', 'use', 'attack', 'retreat', 'endTurn', 'concede', 'selection'])
    .describe('Action type to execute.'),
  entityId: z
    .string()
    .optional()
    .describe('Short ID (e.g. "e1") or GUID of the source card/Pokemon for place/attach/evolve/use/attack.'),
  targetEntityId: z
    .string()
    .optional()
    .describe('Short ID (e.g. "e2") or GUID of the target Pokemon for attach/evolve (pick one from enumerated targetIds).'),
  targetPos: z
    .enum(['Player1Active', 'Player1Bench', 'Player2Active', 'Player2Bench', 'BoardStadium'])
    .optional()
    .describe('Destination board position for place.'),
  actionGuid: z
    .string()
    .optional()
    .describe('Short action ID (e.g. "a1") or GUID for use/attack.'),
  selectedIndex: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe('0-based option index for TextSelection, ActionSelection, or MulliganConfirm (0 = Done).'),
  entityIds: z
    .array(z.string())
    .optional()
    .describe('Short IDs (e.g. ["e10"]) or PRIVATE0..N for EntitySelection; pass [] when revealOnly is true.'),
  groupSelections: z
    .array(
      z.object({
        groupIndex: z.number().int().min(0).describe('0-based SelectionGroup index.'),
        entityIds: z.array(z.string()).describe('Selected entity IDs for this group.'),
      })
    )
    .optional()
    .describe('Per-group entity selections for multi-group EntitySelection prompts.'),
  transfers: z
    .array(
      z.object({
        entityId: z.string().describe('Short ID or GUID of the card being moved/attached.'),
        targetEntityId: z.string().describe('Short ID or GUID of the destination Pokemon.'),
      })
    )
    .optional()
    .describe('Card transfers for ReparentSelection (e.g. Energy acceleration).'),
  damage: z
    .array(
      z.object({
        entityId: z.string().describe('Short ID or GUID of the target Pokemon.'),
        newDamageCounters: z.number().int().min(0).describe('Final damage counters (1 counter = 10 damage).'),
      })
    )
    .optional()
    .describe('Final damage counter assignments for DamageSelection.'),
  auto: z
    .boolean()
    .optional()
    .describe('Fallback flag: let the client auto-resolve the current selection prompt.'),
});

registerTool(
  'ptcg_live_take_action',
  'Execute a main-phase action, a selection answer, or a deterministic serial batch of actions on PTCG Live. Pokemon hp and retreatCost reflect live effective values (baseHp/baseRetreatCost included when modified), attack actions include previewDamage when modified, hand cards use compact strings ("eN:CardName" or "eN:PokemonName [cardSourceId]"), effects/playerEffects use compact strings ("[P|N] Source: Type Val (Duration)" where [P]=positive/beneficial to holder, [N]=negative/restrictive, unsigned Val magnitude, default UntilCanceled omitted), and Pokemon actions use compact strings: "AttackName {Cost} Dmg* (->Preview) [aN]" (* = attack has effect text; (->Preview) = live client preview damage when modified; [aN] = actionGuid), "[Ability] Name [aN]", "[Passive] Name", "[Triggered] Name". Required fields by type: place (entityId + targetPos), attach/evolve (entityId + targetEntityId from targetIds), use/attack (entityId + actionGuid), retreat/endTurn/concede (type only), selection (selectedIndex / entityIds / groupSelections / transfers / damage / auto=true). Use batch:[...] for deterministic non-branching steps. Within a turn, state may set delta:true where unchanged non-empty sections show "<no-change>" and unchanged individual bench Pokemon show { entityId, cardName, delta: "<no-change>" } (full snapshot refreshes every 5th step and on turn/opponent boundaries).',
  {
    type: liveSingleActionSchema.shape.type.optional().describe('Action type (required unless batch is provided).'),
    entityId: liveSingleActionSchema.shape.entityId,
    targetEntityId: liveSingleActionSchema.shape.targetEntityId,
    targetPos: liveSingleActionSchema.shape.targetPos,
    actionGuid: liveSingleActionSchema.shape.actionGuid,
    selectedIndex: liveSingleActionSchema.shape.selectedIndex,
    entityIds: liveSingleActionSchema.shape.entityIds,
    groupSelections: liveSingleActionSchema.shape.groupSelections,
    transfers: liveSingleActionSchema.shape.transfers,
    damage: liveSingleActionSchema.shape.damage,
    auto: liveSingleActionSchema.shape.auto,
    batch: z
      .array(liveSingleActionSchema)
      .min(1)
      .optional()
      .describe('Optional ordered list of deterministic actions to run serially (e.g. place + attach + evolve + attack). Stops early on error or if a selection prompt appears. Note: evolving changes the target Pokemon\'s entityId to the evolution card\'s entityId (attach before evolving, or target the evolution card\'s entityId).'),
    wait: z
      .boolean()
      .default(true)
      .describe('When true (default), wait for animations/turn transition and return the next actionable state or lightweight pendingSelection.'),
    timeout_ms: z
      .number()
      .int()
      .min(500)
      .optional()
      .describe('Maximum milliseconds to wait when wait=true (default: 120000 for endTurn/attack/selection, 60000 for intra-turn actions; returns immediately on actionable state/selection).'),
  },
  async (args) => {
    if (!args.type && (!args.batch || args.batch.length === 0)) {
      throw new Error('Provide either type or a non-empty batch array');
    }
    return ok(await takeLiveAction(args));
  }
);

registerTool(
  'ptcg_live_wait_for_turn',
  'Wait until the PTCG Live desktop client has an actionable turn, pending selection prompt, or gameOver, returning compact board state (or lightweight pendingSelection) plus unseen events (opponent/system + whitelisted self draws/prizes/coin flips/reveals). Hand cards use compact strings ("eN:CardName" or "eN:PokemonName [cardSourceId]"), effects/playerEffects use compact strings ("[P|N] Source: Type Val (Duration)" where [P]=positive/beneficial to holder, [N]=negative/restrictive, unsigned Val magnitude, default UntilCanceled omitted), Pokemon hp and retreatCost are live effective values (baseHp/baseRetreatCost included when modified), attack actions include previewDamage when modified, and Pokemon actions use compact strings: "AttackName {Cost} Dmg* (->Preview) [aN]" (* = attack has effect text; (->Preview) = live client preview damage when modified), "[Ability] Name [aN]", "[Passive] Name", "[Triggered] Name". When delta:true, unchanged non-empty sections show "<no-change>" and unchanged individual bench Pokemon show { entityId, cardName, delta: "<no-change>" }. On gameOver, automatically returns to lobby and attaches postMatchReflection.',
  {
    timeout_ms: z
      .number()
      .int()
      .min(500)
      .default(120000)
      .describe('Maximum milliseconds to wait for an actionable state (returns immediately when ready).'),
    include_self_events: z
      .boolean()
      .default(false)
      .describe('Include all self events in newEvents in addition to opponent/system and whitelisted self outcome events.'),
  },
  async ({ timeout_ms, include_self_events }) => ok(await waitForLiveTurn(timeout_ms, include_self_events))
);

registerTool(
  'ptcg_live_get_decks',
  'List decks in the PTCG Live client with pagination (default 20 decks/page, returning deck name, ID, validity, 2 distinct previewCards, and remainingCount for paging). Pass deck_id/deck_name with include_cards=true to inspect a specific deck list along with playableModes ({ validRule: ["std","exp","tt"], friendMatch: ["std","exp"], testDeck }) and missingCards. Before starting a match with an unfamiliar deck, call this once with deck_id and include_cards=true to review the full 60-card list.',
  {
    page: z
      .number()
      .int()
      .min(1)
      .default(1)
      .describe('1-based page number (default 1).'),
    page_size: z
      .number()
      .int()
      .min(1)
      .max(50)
      .default(20)
      .describe('Decks per page (default 20, max 50).'),
    valid_standard: z
      .boolean()
      .optional()
      .describe('Set true to return only Standard-valid decks.'),
    deck_id: z
      .string()
      .optional()
      .describe('Optional exact deck ID to inspect a single deck.'),
    deck_name: z
      .string()
      .optional()
      .describe('Optional deck name filter (exact or substring match).'),
    include_cards: z
      .boolean()
      .default(false)
      .describe('Include full card ID map and deckText (recommended only when filtering a specific deck).'),
  },
  async ({ page, page_size, valid_standard, deck_id, deck_name, include_cards }) =>
    ok(
      await getLiveDecks({
        page,
        pageSize: page_size,
        validStandard: valid_standard,
        deckId: deck_id,
        deckName: deck_name,
        includeCards: include_cards,
      })
    )
);

registerTool(
  'ptcg_live_select_deck',
  'Set the active deck in PTCG Live by deck_id or deck_name for the given game_mode.',
  {
    deck_id: z.string().optional().describe('Deck ID to set active (preferred over deck_name).'),
    deck_name: z.string().optional().describe('Exact or partial deck name if deck_id is omitted.'),
    game_mode: z
      .enum(['Standard', 'Expanded', 'TrainerTrials'])
      .default('Standard')
      .describe('Game format/mode for active deck selection.'),
  },
  async ({ deck_id, deck_name, game_mode }) =>
    ok(await selectLiveDeck({ deckId: deck_id, deckName: deck_name, gameMode: game_mode }))
);

registerTool(
  'ptcg_live_start_test_deck',
  'Start an offline Test Deck match against the built-in AI using a specified deck (or the active deck), with optional AI deck selection. Requires inLobby=true. If unfamiliar with the chosen deck, call ptcg_live_get_decks(deck_id=..., include_cards=true) first.',
  {
    deck_id: z.string().optional().describe('Player deck ID (uses active deck if omitted).'),
    deck_name: z.string().optional().describe('Player deck name if deck_id is omitted.'),
    game_mode: z
      .enum(['Standard', 'Expanded', 'TrainerTrials'])
      .default('Standard')
      .describe('Game format/mode.'),
    ai_deck_id: z.string().optional().describe('Optional AI opponent deck ID.'),
    ai_deck_name: z.string().optional().describe('Optional AI opponent deck name.'),
    enable_timers: z.boolean().default(false).describe('Whether to enable match turn timers.'),
  },
  async ({ deck_id, deck_name, game_mode, ai_deck_id, ai_deck_name, enable_timers }) =>
    ok(
      await startLiveTestDeck({
        deckId: deck_id,
        deckName: deck_name,
        gameMode: game_mode,
        aiDeckId: ai_deck_id,
        aiDeckName: ai_deck_name,
        enableTimers: enable_timers,
      })
    )
);

registerTool(
  'ptcg_live_start_ranked_match',
  'Select a deck and enter the online Ranked (or Casual) matchmaking queue in PTCG Live. Requires inLobby=true. If unfamiliar with the chosen deck, call ptcg_live_get_decks(deck_id=..., include_cards=true) first. Call ptcg_live_wait_for_turn afterwards to wait until the match loads.',
  {
    deck_id: z.string().optional().describe('Deck ID to queue with (uses active deck if omitted).'),
    deck_name: z.string().optional().describe('Deck name to queue with if deck_id is omitted.'),
    game_mode: z
      .enum(['Standard', 'Expanded', 'TrainerTrials'])
      .default('Standard')
      .describe('Game format/mode (default Standard).'),
    gameplay_type: z
      .enum(['Ranked', 'Casual'])
      .default('Ranked')
      .describe('Matchmaking queue type: Ranked (default) or Casual.'),
  },
  async ({ deck_id, deck_name, game_mode, gameplay_type }) =>
    ok(
      await startLiveMatchmaking({
        deckId: deck_id,
        deckName: deck_name,
        gameMode: game_mode,
        gameplayType: gameplay_type,
      })
    )
);

registerTool(
  'ptcg_live_get_card_info',
  'Look up full card text, attack costs/damages, abilities, weakness/resistance, and evolution info from the PTCG Live card database by card_source_ids or card_names.',
  {
    card_source_ids: z
      .array(z.string())
      .optional()
      .describe('Card source IDs from board state (e.g. ["me2_41", "sv9_98"]).'),
    card_names: z
      .array(z.string())
      .optional()
      .describe('Card names to search in the local card database.'),
  },
  async ({ card_source_ids, card_names }) =>
    ok(await getLiveCardInfo({ ids: card_source_ids, names: card_names }))
);

registerTool(
  'ptcg_live_return_to_lobby',
  'Return the PTCG Live client from a finished match (post-match results/reward screens) back to the main lobby. Normally triggered automatically after gameOver is observed; call this as a manual fallback if the client stays on a post-match or reward overlay.',
  {
    timeout_ms: z
      .number()
      .int()
      .min(3000)
      .max(60000)
      .optional()
      .describe('Maximum milliseconds to wait for lobby readiness (default 25000).'),
    force: z
      .boolean()
      .default(false)
      .describe('Force attempting lobby return even if gameOver is false (use with caution).'),
  },
  async ({ timeout_ms, force }) => ok(await returnToLiveLobby({ timeoutMs: timeout_ms, force }))
);

registerTool(
  'ptcg_live_list_notes',
  'List cross-session PTCG Markdown notes (~/.agy-ptcg-mcp/notes/ or PTCG_NOTES_DIR) with key, title, lineCount, sizeBytes, and updatedAt.',
  {},
  async () => ok(listNotes())
);

registerTool(
  'ptcg_live_read_notes',
  'Read cross-session PTCG notes by key, keys, or all=true. Re-evaluate older notes critically as understanding deepens.',
  {
    key: z
      .string()
      .optional()
      .describe('Single note key to read (e.g. "general" or "decks/dragapult-ex").'),
    keys: z
      .array(z.string())
      .optional()
      .describe('Multiple note keys to read in one call.'),
    all: z
      .boolean()
      .default(false)
      .describe('Set true to read all existing notes (capped at 20 files / 64 KB).'),
  },
  async ({ key, keys, all }) => ok(readNotes({ key, keys, all }))
);

registerTool(
  'ptcg_live_write_notes',
  'Create or overwrite a freeform Markdown note (e.g. general, decks/<name>, matchups/<name>). Write notes in Chinese (keep English card/attack/ability names as needed for exact board matching). Keep entries concise (1-2 lines: condition -> action/reason; split/prune past ~60 lines). Never log play-by-play; freely revise or replace outdated rules.',
  {
    key: z
      .string()
      .describe('Logical note key without .md (e.g. "general", "decks/dragapult-ex", "matchups/wall-decks", or any topic path).'),
    content: z
      .string()
      .describe('Complete freeform Markdown content for this note (replaces existing file).'),
  },
  async ({ key, content }) => ok(writeNote(key, content))
);

registerTool(
  'ptcg_live_delete_notes',
  'Delete an obsolete, redundant, or merged cross-session PTCG note by key.',
  {
    key: z
      .string()
      .describe('Note key to delete (without .md).'),
  },
  async ({ key }) => ok(deleteNote(key))
);

registerTool(
  'ptcg_live_search_collection',
  'Search cards in the player collection and return owned quantities (cardId, name, setId, displayNumber, regulation, formats ["std","exp","tt"], tag, owned). Use owned_only=true when building for Ranked/Casual, or owned_only=false for Test Deck/Friend Match playtesting. Never crafts cards or spends currency.',
  {
    query: z
      .string()
      .optional()
      .describe('Card name or keyword to search (e.g. "Dragapult" or "Crispin").'),
    ids: z
      .array(z.string())
      .optional()
      .describe('Specific card source IDs to check owned quantities for.'),
    set: z
      .string()
      .optional()
      .describe('Optional set ID filter (e.g. "sv6", "twm").'),
    format: z
      .string()
      .optional()
      .describe('Optional format filter ("std"/"Standard", "exp"/"Expanded", "tt"/"TrainerTrials").'),
    category: z
      .string()
      .optional()
      .describe('Optional category filter: Pokemon, Trainer, Energy, Supporter, Item, Tool, Stadium.'),
    owned_only: z
      .boolean()
      .default(true)
      .describe('When true (default), return only cards with owned > 0.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(30)
      .describe('Max results to return (default 30, max 100).'),
  },
  async ({ query, ids, set, format, category, owned_only, limit }) =>
    ok(
      await searchLiveCollection({
        query,
        ids,
        set,
        format,
        category,
        ownedOnly: owned_only,
        limit,
      })
    )
);

registerTool(
  'ptcg_live_create_deck',
  'Create and save a new deck in PTCG Live from standard PTCGL deckText (e.g. "4 Dreepy TWM 128") or a cards ID map ({ cardId: count }). Unowned cards are allowed to be saved for Test Deck/Friend Match playtesting; returns playableModes ({ validRule: ["std","exp","tt"], friendMatch: ["std","exp"], testDeck }; "std" in validRule means Ranked-eligible) and missingCards. Never crafts cards or spends currency.',
  {
    deck_name: z.string().describe('Name for the new deck.'),
    deck_text: z
      .string()
      .optional()
      .describe('Standard PTCGL clipboard deck list text (provide either deck_text or cards).'),
    cards: z
      .record(z.string(), z.number().int().min(1))
      .optional()
      .describe('Map of cardId -> quantity (alternative to deck_text).'),
    set_active: z
      .boolean()
      .default(false)
      .describe('Set the newly created deck as active for game_mode.'),
    game_mode: z
      .enum(['Standard', 'Expanded', 'TrainerTrials'])
      .default('Standard')
      .describe('Game mode when set_active=true.'),
  },
  async ({ deck_name, deck_text, cards, set_active, game_mode }) =>
    ok(
      await createLiveDeck({
        deckName: deck_name,
        deckText: deck_text,
        cards,
        setActive: set_active,
        gameMode: game_mode,
      })
    )
);

registerTool(
  'ptcg_live_update_deck',
  'Update an existing deck in PTCG Live (rename, full replace via deck_text/cards, or incremental changes: add/remove/set/replace). Unowned cards are allowed to be saved for Test Deck/Friend Match playtesting; returns playableModes ({ validRule, friendMatch, testDeck }) and missingCards. Never crafts cards or spends currency.',
  {
    deck_id: z.string().optional().describe('Target deck ID (preferred over deck_name).'),
    deck_name: z.string().optional().describe('Target deck name if deck_id is omitted.'),
    new_name: z.string().optional().describe('Optional new name for the deck.'),
    deck_text: z.string().optional().describe('Replace entire card list using PTCGL deck list text.'),
    cards: z
      .record(z.string(), z.number().int().min(1))
      .optional()
      .describe('Replace entire card list using cardId -> quantity map.'),
    changes: z
      .array(
        z.object({
          op: z.enum(['add', 'remove', 'set', 'replace']).describe('Incremental edit operation.'),
          cardId: z.string().optional().describe('Card ID for add/remove/set.'),
          count: z.number().int().min(0).optional().describe('Quantity delta (for add/remove/replace) or final count (for set).'),
          fromCardId: z.string().optional().describe('Source card ID for replace.'),
          toCardId: z.string().optional().describe('Destination card ID for replace.'),
        })
      )
      .optional()
      .describe('Ordered list of incremental card edits (do not combine with deck_text or cards).'),
  },
  async ({ deck_id, deck_name, new_name, deck_text, cards, changes }) =>
    ok(
      await updateLiveDeck({
        deckId: deck_id,
        deckName: deck_name,
        newName: new_name,
        deckText: deck_text,
        cards,
        changes,
      })
    )
);

registerTool(
  'ptcg_live_delete_deck',
  'Delete a deck from PTCG Live by exact deck_id or exact deck_name (refuses ambiguous substring deletes).',
  {
    deck_id: z.string().optional().describe('Exact deck ID to delete (preferred).'),
    deck_name: z.string().optional().describe('Exact deck name to delete if deck_id is omitted.'),
  },
  async ({ deck_id, deck_name }) => ok(await deleteLiveDeck({ deckId: deck_id, deckName: deck_name }))
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  console.error('Fatal MCP server error:', err);
  process.exit(1);
});
