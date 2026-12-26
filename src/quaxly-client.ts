import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  buildPostMatchReflectionPayload,
  buildPreMatchNotesPayload,
} from './notes-store';

const DEFAULT_BASE_URL = process.env.QUAXLY_MCP_URL || 'http://127.0.0.1:27182';
const DEBUG_LOG_PATH = path.join(os.tmpdir(), 'agy-ptcg-mcp', 'debug-log.jsonl');
const DEBUG_RING_MAX = 30;

let cursorMatchId: string | null = null;
let lastSeenEventSeq = 0;
let lastLoggedMatchId: string | null = null;
let lastActionKey: string | null = null;
let lastActionTurn: number | null = null;
let lastActionSeq: number | null = null;
let lastSeenDebugMarkCount: number | null = null;
let lastKnownDeckId: string | null = null;
let lastKnownDeckName: string | null = null;
let preMatchNotesShownAt: number | null = null;
let notesInjectedMatchId: string | null = null;
let reflectionInjectedMatchId: string | null = null;
const debugRing: Record<string, unknown>[] = [];

function logDebugEntry(entry: Record<string, unknown>) {
  debugRing.push({
    ts: new Date().toLocaleString('sv-SE'),
    ...entry,
  });
  if (debugRing.length > DEBUG_RING_MAX) {
    debugRing.shift();
  }
}

function flushDebugRingOnHotkey(markCount: number) {
  try {
    fs.mkdirSync(path.dirname(DEBUG_LOG_PATH), { recursive: true });
    const record = {
      ts: new Date().toLocaleString('sv-SE'),
      trigger: 'hotkey_F9',
      markCount,
      matchId: cursorMatchId,
      lastSeenEventSeq,
      recentOps: [...debugRing],
    };
    fs.appendFileSync(DEBUG_LOG_PATH, JSON.stringify(record) + '\n', 'utf8');
  } catch {
    // never fail gameplay calls on debug logging
  }
}

function syncCursorMatch(matchId?: string | null): boolean {
  if (matchId && matchId !== cursorMatchId) {
    cursorMatchId = matchId;
    lastSeenEventSeq = 0;
    return true;
  }
  return false;
}

async function requestJson<T = any>(path: string, init?: RequestInit): Promise<T> {
  const url = `${DEFAULT_BASE_URL.replace(/\/+$/, '')}${path}`;
  const res = await fetch(url, init);
  const text = await res.text();
  let parsed: any;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`Invalid JSON from Quaxly.McpBridge (${res.status}): ${text}`);
  }
  if (!res.ok) {
    throw new Error(parsed?.error || `HTTP ${res.status} on ${path}`);
  }
  return parsed as T;
}

export function getLiveStatus() {
  return requestJson('/health');
}

export async function pollLiveState() {
  const poll = await requestJson('/poll');
  if (typeof poll?.debugMarkCount === 'number') {
    if (lastSeenDebugMarkCount === null) {
      lastSeenDebugMarkCount = poll.debugMarkCount;
    } else if (poll.debugMarkCount > lastSeenDebugMarkCount) {
      lastSeenDebugMarkCount = poll.debugMarkCount;
      flushDebugRingOnHotkey(poll.debugMarkCount);
    }
  }
  return poll;
}

const MAX_CONSECUTIVE_DELTAS = 4;

type SectionSnapshot = {
  stadium: string | null;
  opponent: string | null;
  selfActive: string | null;
  selfBench: string | null;
  selfHand: string | null;
  selfDiscard: string | null;
  selfLostZone: string | null;
  selfBenchById: Record<string, string>;
  oppBenchById: Record<string, string>;
};

let deltaAnchor: {
  matchId: string | null;
  turnNumber: number;
  isMyTurn: boolean;
  isSetupPhase: boolean;
  consecutiveDeltas: number;
  sections: SectionSnapshot;
} | null = null;

function serializeSection(val: unknown): string | null {
  return val === undefined || val === null ? null : JSON.stringify(val);
}

function captureBenchMap(bench: unknown): Record<string, string> {
  const map: Record<string, string> = {};
  if (!Array.isArray(bench)) return map;
  for (const p of bench) {
    if (p && typeof p === 'object' && typeof (p as any).entityId === 'string') {
      map[(p as any).entityId] = JSON.stringify(p);
    }
  }
  return map;
}

function captureSections(state: any): SectionSnapshot {
  return {
    stadium: serializeSection(state?.stadium),
    opponent: serializeSection(state?.opponent),
    selfActive: serializeSection(state?.self?.active),
    selfBench: serializeSection(state?.self?.bench),
    selfHand: serializeSection(state?.self?.hand),
    selfDiscard: serializeSection(state?.self?.discard),
    selfLostZone: serializeSection(state?.self?.lostZone),
    selfBenchById: captureBenchMap(state?.self?.bench),
    oppBenchById: captureBenchMap(state?.opponent?.bench),
  };
}

function applyBenchItemDelta(bench: unknown, prevMap: Record<string, string>) {
  if (!Array.isArray(bench) || Object.keys(prevMap).length === 0) return bench;
  return bench.map((p) => {
    if (
      p &&
      typeof p === 'object' &&
      typeof (p as any).entityId === 'string' &&
      prevMap[(p as any).entityId] === JSON.stringify(p)
    ) {
      return {
        entityId: (p as any).entityId,
        cardName: (p as any).cardName,
        delta: '<no-change>',
      };
    }
    return p;
  });
}

function hasNonSelfEvent(newEvents: unknown): boolean {
  if (!Array.isArray(newEvents)) return false;
  return newEvents.some(
    (line) =>
      typeof line === 'string' &&
      (line.includes(' OPP] ') || line.includes(' AI] ') || line.includes(' SYS] '))
  );
}

function compactStateForLlm(state: any) {
  if (!state || typeof state !== 'object') return state;
  const { inMatch: _inMatch, matchId: _matchId, latestEventSeq: _seq, ...rest } = state;
  return rest;
}

function applySectionDelta(rawState: any, forceFull: boolean) {
  const compacted = compactStateForLlm(rawState);
  if (!rawState || typeof rawState !== 'object' || !rawState.inMatch) {
    deltaAnchor = null;
    return compacted;
  }

  const matchId = rawState.matchId ?? null;
  const turnNumber = typeof rawState.turnNumber === 'number' ? rawState.turnNumber : 0;
  const isMyTurn = Boolean(rawState.isMyTurn);
  const isSetupPhase = Boolean(rawState.isSetupPhase);
  const curSections = captureSections(compacted);

  const canUseDelta =
    !forceFull &&
    deltaAnchor !== null &&
    deltaAnchor.matchId === matchId &&
    deltaAnchor.turnNumber === turnNumber &&
    deltaAnchor.isMyTurn === isMyTurn &&
    deltaAnchor.isSetupPhase === isSetupPhase &&
    !rawState.gameOver &&
    deltaAnchor.consecutiveDeltas < MAX_CONSECUTIVE_DELTAS &&
    !hasNonSelfEvent(rawState.newEvents);

  if (!canUseDelta) {
    deltaAnchor = {
      matchId,
      turnNumber,
      isMyTurn,
      isSetupPhase,
      consecutiveDeltas: 0,
      sections: curSections,
    };
    return compacted;
  }

  const prev = deltaAnchor!.sections;
  const out: any = { delta: true, ...compacted };

  const applyTopKey = (key: 'stadium' | 'opponent', prevVal: string | null, curVal: string | null) => {
    if (prevVal === null && curVal === null) {
      delete out[key];
    } else if (prevVal !== null && curVal === null) {
      out[key] = null;
    } else if (prevVal !== null && curVal === prevVal) {
      out[key] = '<no-change>';
    }
  };

  applyTopKey('stadium', prev.stadium, curSections.stadium);
  applyTopKey('opponent', prev.opponent, curSections.opponent);
  if (out.opponent && typeof out.opponent === 'object' && Array.isArray(out.opponent.bench)) {
    out.opponent = {
      ...out.opponent,
      bench: applyBenchItemDelta(out.opponent.bench, prev.oppBenchById),
    };
  }

  if (out.self && typeof out.self === 'object') {
    const selfCopy = { ...out.self };
    const applySelfKey = (key: string, prevVal: string | null, curVal: string | null) => {
      if (prevVal === null && curVal === null) {
        delete selfCopy[key];
      } else if (prevVal !== null && curVal === null) {
        selfCopy[key] = null;
      } else if (prevVal !== null && curVal === prevVal) {
        selfCopy[key] = '<no-change>';
      }
    };
    applySelfKey('active', prev.selfActive, curSections.selfActive);
    applySelfKey('bench', prev.selfBench, curSections.selfBench);
    if (Array.isArray(selfCopy.bench)) {
      selfCopy.bench = applyBenchItemDelta(selfCopy.bench, prev.selfBenchById);
    }
    applySelfKey('hand', prev.selfHand, curSections.selfHand);
    applySelfKey('discard', prev.selfDiscard, curSections.selfDiscard);
    applySelfKey('lostZone', prev.selfLostZone, curSections.selfLostZone);
    out.self = selfCopy;
  }

  deltaAnchor = {
    matchId,
    turnNumber,
    isMyTurn,
    isSetupPhase,
    consecutiveDeltas: deltaAnchor!.consecutiveDeltas + 1,
    sections: curSections,
  };

  return out;
}

async function fetchRawLiveState(options?: {
  includeSelfEvents?: boolean;
  advanceCursor?: boolean;
  sinceSeq?: number;
}) {
  const includeSelf = options?.includeSelfEvents ?? false;
  const advanceCursor = options?.advanceCursor ?? true;
  const since = options?.sinceSeq ?? lastSeenEventSeq;

  let state = await requestJson(
    `/state?since=${encodeURIComponent(String(since))}&includeSelf=${includeSelf ? 'true' : 'false'}`
  );

  if (options?.sinceSeq === undefined && syncCursorMatch(state?.matchId) && since !== 0) {
    state = await requestJson(
      `/state?since=0&includeSelf=${includeSelf ? 'true' : 'false'}`
    );
  }

  if (advanceCursor && typeof state?.latestEventSeq === 'number') {
    lastSeenEventSeq = state.latestEventSeq;
  }
  return state;
}

export async function getLiveState(options?: {
  includeSelfEvents?: boolean;
  advanceCursor?: boolean;
  sinceSeq?: number;
  allowDelta?: boolean;
}) {
  const state = await fetchRawLiveState(options);
  return applySectionDelta(state, !options?.allowDelta);
}

export async function getLiveEvents(options?: {
  sinceSeq?: number;
  includeSelfEvents?: boolean;
  advanceCursor?: boolean;
}) {
  const includeSelf = options?.includeSelfEvents ?? false;
  const advanceCursor = options?.advanceCursor ?? true;
  const since = options?.sinceSeq ?? lastSeenEventSeq;

  let res = await requestJson(
    `/events?since=${encodeURIComponent(String(since))}&includeSelf=${includeSelf ? 'true' : 'false'}`
  );

  if (options?.sinceSeq === undefined && syncCursorMatch(res?.matchId) && since !== 0) {
    res = await requestJson(
      `/events?since=0&includeSelf=${includeSelf ? 'true' : 'false'}`
    );
  }

  if (advanceCursor && options?.sinceSeq === undefined && typeof res?.latestEventSeq === 'number') {
    lastSeenEventSeq = res.latestEventSeq;
  }
  return res;
}

export function getLiveActions() {
  return requestJson('/actions');
}

type WaitAfterSnapshot = {
  turnNumber?: number;
  latestEventSeq?: number;
  isSetupPhase?: boolean;
  selectionId?: string | null;
  requireProgress?: boolean;
  expectSelection?: boolean;
};

function hasProgressed(poll: any, snap?: WaitAfterSnapshot, sawProcessing = false, elapsedMs = 0): boolean {
  if (!snap?.requireProgress) return true;
  if (poll?.gameOver) return true;
  if (poll?.hasSelection && poll?.selectionId !== snap.selectionId) return true;
  if (poll?.isOperationProcessing) return false;
  if (snap.expectSelection && !poll?.hasSelection && elapsedMs < 2500) return false;
  if (poll?.turnNumber !== snap.turnNumber) return true;
  if (poll?.latestEventSeq !== snap.latestEventSeq) return true;
  if (poll?.isSetupPhase !== snap.isSetupPhase) return true;
  if (sawProcessing) return true;
  if (elapsedMs >= 1500) return true;
  return false;
}

async function waitBetweenBatchSteps(before: any, stepType?: string): Promise<{ ok: boolean; stopEarly?: boolean }> {
  const isEvolve = stepType === 'evolve';
  const deadline = Date.now() + 4000;
  const start = Date.now();
  let sawProcessing = false;
  await new Promise((r) => setTimeout(r, isEvolve ? 500 : 300));

  while (Date.now() < deadline) {
    const poll = await pollLiveState();
    if (!poll?.inMatch || poll?.gameOver || poll?.hasSelection) {
      return { ok: true, stopEarly: true };
    }
    if (poll.isOperationProcessing) {
      sawProcessing = true;
    } else if (
      poll.latestEventSeq !== before?.latestEventSeq ||
      poll.turnNumber !== before?.turnNumber ||
      sawProcessing ||
      Date.now() - start >= (isEvolve ? 900 : 650)
    ) {
      await new Promise((r) => setTimeout(r, isEvolve ? 400 : 200));
      return { ok: true, stopEarly: false };
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return { ok: true, stopEarly: false };
}

export async function takeLiveAction(body: Record<string, any>) {
  const start = Date.now();
  const { wait = true, timeout_ms, batch, ...actionBody } = body;
  const finalActionType =
    Array.isArray(batch) && batch.length > 0
      ? batch[batch.length - 1]?.type
      : actionBody.type;
  const isTurnPassing =
    finalActionType === 'endTurn' ||
    finalActionType === 'attack' ||
    finalActionType === 'selection';
  const effectiveTimeoutMs =
    typeof timeout_ms === 'number' ? timeout_ms : isTurnPassing ? 120000 : 60000;

  if (Array.isArray(batch) && batch.length > 0) {
    const executedSteps: string[] = [];
    let lastBefore: any = null;
    let lastType: string | undefined;

    for (let i = 0; i < batch.length; i++) {
      const step = batch[i];
      lastBefore = await pollLiveState().catch(() => null);
      lastType = step?.type;
      const res = await requestJson('/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(step),
      });
      if (!res?.ok) {
        const current = await waitForLiveTurn(5000);
        const out = {
          ok: false,
          failedIndex: i,
          executedSteps,
          error: res?.error || 'Batch step failed',
          ...current,
        };
        logDebugEntry({
          op: 'take_action_batch',
          matchId: cursorMatchId,
          durationMs: Date.now() - start,
          stepCount: batch.length,
          failedIndex: i,
          error: out.error,
          anomalies: ['ACTION_ERROR'],
        });
        return out;
      }
      executedSteps.push(res.executed);

      if (i < batch.length - 1) {
        const between = await waitBetweenBatchSteps(lastBefore, lastType);
        if (between.stopEarly) {
          const next = await waitForLiveTurn(effectiveTimeoutMs);
          const durationMs = Date.now() - start;
          const anomalies: string[] = [];
          if (durationMs >= 15000) anomalies.push('SLOW_ACTION');
          if ((next as any)?.timedOut) anomalies.push('TIMEOUT');
          logDebugEntry({
            op: 'take_action_batch',
            matchId: cursorMatchId,
            durationMs,
            stoppedEarly: true,
            executedSteps,
            turn: (next as any)?.state?.turnNumber ?? lastBefore?.turnNumber,
            anomalies: anomalies.length > 0 ? anomalies : undefined,
          });
          return { ok: true, stoppedEarly: true, executedSteps, ...next };
        }
      }
    }

    if (wait !== false) {
      const next = await waitForLiveTurn(effectiveTimeoutMs, false, {
        turnNumber: lastBefore?.turnNumber,
        latestEventSeq: lastBefore?.latestEventSeq,
        isSetupPhase: lastBefore?.isSetupPhase,
        selectionId: lastBefore?.selectionId,
        requireProgress: true,
        expectSelection: lastType === 'retreat',
      });
      const durationMs = Date.now() - start;
      const anomalies: string[] = [];
      if (durationMs >= 15000) anomalies.push('SLOW_ACTION');
      if ((next as any)?.timedOut) anomalies.push('TIMEOUT');
      logDebugEntry({
        op: 'take_action_batch',
        matchId: cursorMatchId,
        durationMs,
        executedSteps,
        turn: (next as any)?.state?.turnNumber ?? lastBefore?.turnNumber,
        anomalies: anomalies.length > 0 ? anomalies : undefined,
      });
      return { ok: true, executedSteps, ...next };
    }
    logDebugEntry({
      op: 'take_action_batch',
      matchId: cursorMatchId,
      durationMs: Date.now() - start,
      executedSteps,
    });
    return { ok: true, executedSteps };
  }

  const before = wait !== false ? await pollLiveState().catch(() => null) : null;
  const actionKey = JSON.stringify({
    type: actionBody.type,
    entityId: actionBody.entityId,
    targetEntityId: actionBody.targetEntityId,
    targetPos: actionBody.targetPos,
    actionGuid: actionBody.actionGuid,
    selectedIndex: actionBody.selectedIndex,
  });

  const res = await requestJson('/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(actionBody),
  });
  if (res?.ok && wait !== false) {
    await new Promise((r) => setTimeout(r, 150));
    const next = await waitForLiveTurn(effectiveTimeoutMs, false, {
      turnNumber: before?.turnNumber,
      latestEventSeq: before?.latestEventSeq,
      isSetupPhase: before?.isSetupPhase,
      selectionId: before?.selectionId,
      requireProgress: true,
      expectSelection: actionBody.type === 'retreat',
    });
    const durationMs = Date.now() - start;
    const afterPoll = await pollLiveState().catch(() => null);
    const anomalies: string[] = [];
    if (durationMs >= 15000) anomalies.push('SLOW_ACTION');
    if ((next as any)?.timedOut) anomalies.push('TIMEOUT');
    if (
      lastActionKey === actionKey &&
      before?.turnNumber !== undefined &&
      before?.turnNumber === afterPoll?.turnNumber &&
      before?.latestEventSeq === afterPoll?.latestEventSeq &&
      lastActionTurn === before?.turnNumber &&
      lastActionSeq === before?.latestEventSeq
    ) {
      anomalies.push('REPEAT_NO_PROGRESS');
    }
    lastActionKey = actionKey;
    lastActionTurn = afterPoll?.turnNumber ?? before?.turnNumber ?? null;
    lastActionSeq = afterPoll?.latestEventSeq ?? before?.latestEventSeq ?? null;

    logDebugEntry({
      op: 'take_action',
      matchId: cursorMatchId,
      action: actionBody.type,
      durationMs,
      turn: afterPoll?.turnNumber ?? before?.turnNumber,
      mode: (next as any)?.mode ?? 'main',
      anomalies: anomalies.length > 0 ? anomalies : undefined,
    });
    return { ok: true, executed: res.executed, ...next };
  }
  if (!res?.ok) {
    logDebugEntry({
      op: 'take_action',
      matchId: cursorMatchId,
      action: actionBody.type,
      durationMs: Date.now() - start,
      error: res?.error,
      anomalies: ['ACTION_ERROR'],
    });
  }
  return res;
}

export function getLiveDecks(options?: {
  includeCards?: boolean;
  deckId?: string;
  deckName?: string;
  page?: number;
  pageSize?: number;
  validStandard?: boolean;
}) {
  const params = new URLSearchParams();
  if (options?.includeCards) params.set('includeCards', 'true');
  if (options?.deckId) params.set('deckId', options.deckId);
  if (options?.deckName) params.set('deckName', options.deckName);
  if (options?.page !== undefined) params.set('page', String(options.page));
  if (options?.pageSize !== undefined) params.set('pageSize', String(options.pageSize));
  if (options?.validStandard !== undefined) params.set('validStandard', String(options.validStandard));
  const qs = params.toString();
  return requestJson(`/decks${qs ? `?${qs}` : ''}`);
}

export async function selectLiveDeck(body: { deckId?: string; deckName?: string; gameMode?: string }) {
  const res = await requestJson('/decks/select', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res?.ok) {
    lastKnownDeckId = res?.deckId || body.deckId || lastKnownDeckId;
    lastKnownDeckName = res?.deckName || body.deckName || lastKnownDeckName;
  }
  return res;
}

export async function startLiveTestDeck(body: {
  deckId?: string;
  deckName?: string;
  gameMode?: string;
  aiDeckId?: string;
  aiDeckName?: string;
  enableTimers?: boolean;
}) {
  const res = await requestJson('/decks/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res?.ok) {
    lastKnownDeckId = res?.deckId || body.deckId || (res?.pending ? null : lastKnownDeckId);
    lastKnownDeckName = res?.deckName || body.deckName || (res?.pending ? null : lastKnownDeckName);
    let matchNotes: ReturnType<typeof buildPreMatchNotesPayload>;
    try {
      matchNotes = buildPreMatchNotesPayload(lastKnownDeckName);
    } catch {
      matchNotes = undefined;
    }
    if (matchNotes) {
      preMatchNotesShownAt = Date.now();
      return { ...res, matchNotes };
    }
  }
  return res;
}

export async function startLiveMatchmaking(body: {
  deckId?: string;
  deckName?: string;
  gameMode?: string;
  gameplayType?: string;
}) {
  const res = await requestJson('/decks/matchmaking', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res?.ok) {
    lastKnownDeckId = res?.deckId || body.deckId || lastKnownDeckId;
    lastKnownDeckName = res?.deckName || body.deckName || lastKnownDeckName;
    let matchNotes: ReturnType<typeof buildPreMatchNotesPayload>;
    try {
      matchNotes = buildPreMatchNotesPayload(lastKnownDeckName);
    } catch {
      matchNotes = undefined;
    }
    if (matchNotes) {
      preMatchNotesShownAt = Date.now();
      return { ...res, matchNotes };
    }
  }
  return res;
}

export function returnToLiveLobby(options?: { timeoutMs?: number; force?: boolean }) {
  return requestJson('/match/return-lobby', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options?.force !== undefined ? { force: options.force } : {}),
    }),
  });
}

export function getLiveCardInfo(options: { ids?: string[]; names?: string[] }) {
  const params = new URLSearchParams();
  if (options.ids && options.ids.length > 0) params.set('ids', options.ids.join(','));
  if (options.names && options.names.length > 0) params.set('names', options.names.join(','));
  const qs = params.toString();
  return requestJson(`/cards${qs ? `?${qs}` : ''}`);
}

export function searchLiveCollection(options: {
  query?: string;
  ids?: string[];
  set?: string;
  format?: string;
  category?: string;
  ownedOnly?: boolean;
  limit?: number;
}) {
  const params = new URLSearchParams();
  if (options.query) params.set('query', options.query);
  if (options.ids && options.ids.length > 0) params.set('ids', options.ids.join(','));
  if (options.set) params.set('set', options.set);
  if (options.format) params.set('format', options.format);
  if (options.category) params.set('category', options.category);
  if (options.ownedOnly !== undefined) params.set('ownedOnly', String(options.ownedOnly));
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  const qs = params.toString();
  return requestJson(`/collection${qs ? `?${qs}` : ''}`);
}

export async function createLiveDeck(body: {
  deckName: string;
  deckText?: string;
  cards?: Record<string, number>;
  setActive?: boolean;
  gameMode?: string;
}) {
  const res = await requestJson('/decks/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res?.ok && body.setActive && res?.setActiveSuccess !== false && res?.deckName) {
    lastKnownDeckId = res.deckId || lastKnownDeckId;
    lastKnownDeckName = res.deckName;
  }
  return res;
}

export async function updateLiveDeck(body: {
  deckId?: string;
  deckName?: string;
  newName?: string;
  deckText?: string;
  cards?: Record<string, number>;
  changes?: Array<{
    op: 'add' | 'remove' | 'set' | 'replace';
    cardId?: string;
    count?: number;
    fromCardId?: string;
    toCardId?: string;
  }>;
}) {
  const res = await requestJson('/decks/update', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res?.ok && body.newName) {
    const matchedById = Boolean(body.deckId && lastKnownDeckId && body.deckId === lastKnownDeckId);
    const matchedByName = Boolean(
      body.deckName &&
        lastKnownDeckName &&
        body.deckName.toLowerCase() === lastKnownDeckName.toLowerCase()
    );
    if (matchedById || matchedByName) {
      lastKnownDeckName = res.deckName ?? body.newName;
    }
  }
  return res;
}

export function deleteLiveDeck(body: { deckId?: string; deckName?: string }) {
  return requestJson('/decks/delete', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export async function waitForLiveTurn(
  timeoutMs = 120000,
  includeSelfEvents = false,
  waitAfter?: WaitAfterSnapshot
) {
  const start = Date.now();
  let deadline = start + timeoutMs;
  let graceExtended = false;
  let sawProcessing = false;
  let sawInMatch = Boolean(waitAfter);
  let lastPoll: any = null;

  while (Date.now() < deadline) {
    const poll = await pollLiveState();
    lastPoll = poll;
    if (!poll.inMatch) {
      if (sawInMatch) {
        deltaAnchor = null;
        const tailEvents = await getLiveEvents({ includeSelfEvents }).catch(() => null);
        const matchKey = cursorMatchId ?? 'unknown';
        let postMatchReflection: ReturnType<typeof buildPostMatchReflectionPayload> | undefined;
        if (reflectionInjectedMatchId !== matchKey) {
          reflectionInjectedMatchId = matchKey;
          postMatchReflection = buildPostMatchReflectionPayload(lastKnownDeckName);
        }
        const lobby = await returnToLiveLobby({ timeoutMs: 12000 }).catch((err: any) => ({
          ok: false,
          returnedToLobby: false,
          error: err?.message || String(err),
        }));
        return {
          ready: false,
          inMatch: false,
          state: poll,
          ...(Array.isArray(tailEvents?.events) && tailEvents.events.length > 0
            ? { newEvents: tailEvents.events }
            : {}),
          returnedToLobby: Boolean(lobby?.returnedToLobby),
          ...(lobby?.returnedToLobby ? {} : { lobbyError: lobby?.error || 'Timed out returning to lobby' }),
          ...(postMatchReflection ? { postMatchReflection } : {}),
        };
      }
      await new Promise((r) => setTimeout(r, 500));
      continue;
    }
    sawInMatch = true;
    if (poll.isOperationProcessing) {
      sawProcessing = true;
    }

    const progressed = hasProgressed(poll, waitAfter, sawProcessing, Date.now() - start);
    const maybeReady =
      poll.gameOver ||
      poll.hasSelection ||
      (!poll.isOperationProcessing &&
        ((poll.isMyTurn && poll.canPerformNewActions) || (poll.isSetupPhase && !poll.setupReady)));

    if (progressed && maybeReady) {
      const actions = await getLiveActions();
      if (
        poll.gameOver ||
        actions.mode === 'selection' ||
        (actions.mode === 'main' && Array.isArray(actions.actions) && actions.actions.length > 0)
      ) {
        const isNewMatchStart = Boolean(poll.matchId && poll.matchId !== lastLoggedMatchId);
        if (isNewMatchStart) {
          lastLoggedMatchId = poll.matchId;
          if (typeof poll.turnNumber === 'number' && poll.turnNumber > 1) {
            logDebugEntry({
              op: 'wait_for_turn',
              matchId: poll.matchId,
              turn: poll.turnNumber,
              anomalies: ['STALE_TURN_ON_START'],
            });
          }
        }
        const rawState = await fetchRawLiveState({ includeSelfEvents, advanceCursor: true });
        if (poll.gameOver || rawState?.gameOver) {
          deltaAnchor = null;
          const matchKey = poll.matchId ?? cursorMatchId ?? 'unknown';
          let postMatchReflection: ReturnType<typeof buildPostMatchReflectionPayload> | undefined;
          if (reflectionInjectedMatchId !== matchKey) {
            reflectionInjectedMatchId = matchKey;
            postMatchReflection = buildPostMatchReflectionPayload(lastKnownDeckName);
          }
          const lobby = await returnToLiveLobby({ timeoutMs: 25000 }).catch((err: any) => ({
            ok: false,
            returnedToLobby: false,
            error: err?.message || String(err),
          }));
          return {
            ready: true,
            state: applySectionDelta(rawState, true),
            actions: actions.actions ?? [],
            returnedToLobby: Boolean(lobby?.returnedToLobby),
            ...(lobby?.returnedToLobby ? {} : { lobbyError: lobby?.error || 'Timed out returning to lobby' }),
            ...(postMatchReflection ? { postMatchReflection } : {}),
          };
        }
        let matchNotes: ReturnType<typeof buildPreMatchNotesPayload> | undefined;
        if (poll.matchId && poll.matchId !== notesInjectedMatchId) {
          notesInjectedMatchId = poll.matchId;
          const shownRecently =
            preMatchNotesShownAt !== null && Date.now() - preMatchNotesShownAt < 120000;
          preMatchNotesShownAt = null;
          if (!shownRecently) {
            const d = await getLiveDecks({ page: 1, pageSize: 1 }).catch(() => null);
            if (d?.decks?.[0]?.name) {
              lastKnownDeckName = d.decks[0].name;
            }
            try {
              matchNotes = buildPreMatchNotesPayload(lastKnownDeckName);
            } catch {
              matchNotes = undefined;
            }
          }
        }
        if (actions.mode === 'selection' && rawState?.pendingSelection) {
          const hasNewEvents = Array.isArray(rawState.newEvents) && rawState.newEvents.length > 0;
          if (!hasNewEvents && !rawState.gameOver) {
            return {
              ready: true,
              mode: 'selection',
              pendingSelection: rawState.pendingSelection,
              ...(matchNotes ? { matchNotes } : {}),
            };
          }
          return {
            ready: true,
            mode: 'selection',
            state: applySectionDelta(rawState, false),
            ...(matchNotes ? { matchNotes } : {}),
          };
        }
        return {
          ready: true,
          state: applySectionDelta(rawState, false),
          actions: actions.actions ?? [],
          ...(matchNotes ? { matchNotes } : {}),
        };
      }
    }
    await new Promise((r) => setTimeout(r, 250));
    if (
      Date.now() >= deadline &&
      !graceExtended &&
      sawInMatch &&
      lastPoll?.isMyTurn &&
      lastPoll?.isOperationProcessing
    ) {
      graceExtended = true;
      deadline = Date.now() + 3000;
    }
  }
  if (!sawInMatch) {
    const out = {
      ready: false,
      timedOut: true,
      inMatch: false,
      inMatchQueue: Boolean(lastPoll?.inMatchQueue),
      state: lastPoll ?? { inMatch: false },
    };
    logDebugEntry({
      op: 'wait_for_turn',
      inMatch: false,
      inMatchQueue: out.inMatchQueue,
      durationMs: Date.now() - start,
      anomalies: ['TIMEOUT'],
    });
    return out;
  }
  const [state, actions] = await Promise.all([
    getLiveState({ includeSelfEvents, advanceCursor: true }),
    getLiveActions(),
  ]);
  logDebugEntry({
    op: 'wait_for_turn',
    matchId: cursorMatchId,
    durationMs: Date.now() - start,
    turn: (state as any)?.turnNumber,
    anomalies: ['TIMEOUT'],
  });
  return { ready: false, timedOut: true, state, actions: actions.actions ?? [] };
}
