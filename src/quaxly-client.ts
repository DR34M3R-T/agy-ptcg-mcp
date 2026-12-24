const DEFAULT_BASE_URL = process.env.QUAXLY_MCP_URL || 'http://127.0.0.1:27182';

let cursorMatchId: string | null = null;
let lastSeenEventSeq = 0;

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

export function pollLiveState() {
  return requestJson('/poll');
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

function captureSections(state: any): SectionSnapshot {
  return {
    stadium: serializeSection(state?.stadium),
    opponent: serializeSection(state?.opponent),
    selfActive: serializeSection(state?.self?.active),
    selfBench: serializeSection(state?.self?.bench),
    selfHand: serializeSection(state?.self?.hand),
    selfDiscard: serializeSection(state?.self?.discard),
    selfLostZone: serializeSection(state?.self?.lostZone),
  };
}

function hasNonSelfEvent(newEvents: unknown): boolean {
  if (!Array.isArray(newEvents)) return false;
  return newEvents.some(
    (line) => typeof line === 'string' && (line.includes(' AI] ') || line.includes(' SYS] '))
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

export async function getLiveState(options?: {
  includeSelfEvents?: boolean;
  advanceCursor?: boolean;
  sinceSeq?: number;
  allowDelta?: boolean;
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

async function waitBetweenBatchSteps(before: any): Promise<{ ok: boolean; stopEarly?: boolean }> {
  const deadline = Date.now() + 4000;
  const start = Date.now();
  let sawProcessing = false;
  await new Promise((r) => setTimeout(r, 150));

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
      Date.now() - start >= 500
    ) {
      return { ok: true, stopEarly: false };
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return { ok: true, stopEarly: false };
}

export async function takeLiveAction(body: Record<string, any>) {
  const { wait = true, timeout_ms = 60000, batch, ...actionBody } = body;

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
        return {
          ok: false,
          failedIndex: i,
          executedSteps,
          error: res?.error || 'Batch step failed',
          ...current,
        };
      }
      executedSteps.push(res.executed);

      if (i < batch.length - 1) {
        const between = await waitBetweenBatchSteps(lastBefore);
        if (between.stopEarly) {
          const next = await waitForLiveTurn(timeout_ms);
          return { ok: true, stoppedEarly: true, executedSteps, ...next };
        }
      }
    }

    if (wait !== false) {
      const next = await waitForLiveTurn(timeout_ms, false, {
        turnNumber: lastBefore?.turnNumber,
        latestEventSeq: lastBefore?.latestEventSeq,
        isSetupPhase: lastBefore?.isSetupPhase,
        selectionId: lastBefore?.selectionId,
        requireProgress: true,
        expectSelection: lastType === 'retreat',
      });
      return { ok: true, executedSteps, ...next };
    }
    return { ok: true, executedSteps };
  }

  const before = wait !== false ? await pollLiveState().catch(() => null) : null;
  const res = await requestJson('/action', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(actionBody),
  });
  if (res?.ok && wait !== false) {
    await new Promise((r) => setTimeout(r, 150));
    const next = await waitForLiveTurn(timeout_ms, false, {
      turnNumber: before?.turnNumber,
      latestEventSeq: before?.latestEventSeq,
      isSetupPhase: before?.isSetupPhase,
      selectionId: before?.selectionId,
      requireProgress: true,
      expectSelection: actionBody.type === 'retreat',
    });
    return { ok: true, executed: res.executed, ...next };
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

export function selectLiveDeck(body: { deckId?: string; deckName?: string; gameMode?: string }) {
  return requestJson('/decks/select', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function startLiveTestDeck(body: {
  deckId?: string;
  deckName?: string;
  gameMode?: string;
  aiDeckId?: string;
  aiDeckName?: string;
  enableTimers?: boolean;
}) {
  return requestJson('/decks/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function startLiveMatchmaking(body: {
  deckId?: string;
  deckName?: string;
  gameMode?: string;
  gameplayType?: string;
}) {
  return requestJson('/decks/matchmaking', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export function getLiveCardInfo(options: { ids?: string[]; names?: string[] }) {
  const params = new URLSearchParams();
  if (options.ids && options.ids.length > 0) params.set('ids', options.ids.join(','));
  if (options.names && options.names.length > 0) params.set('names', options.names.join(','));
  const qs = params.toString();
  return requestJson(`/cards${qs ? `?${qs}` : ''}`);
}

export async function waitForLiveTurn(
  timeoutMs = 60000,
  includeSelfEvents = false,
  waitAfter?: WaitAfterSnapshot
) {
  const start = Date.now();
  const deadline = start + timeoutMs;
  let sawProcessing = false;
  let sawInMatch = Boolean(waitAfter);
  let lastPoll: any = null;

  while (Date.now() < deadline) {
    const poll = await pollLiveState();
    lastPoll = poll;
    if (!poll.inMatch) {
      if (sawInMatch) {
        return { ready: false, inMatch: false, state: poll };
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
        const state = await getLiveState({ includeSelfEvents, advanceCursor: true, allowDelta: true });
        if (actions.mode === 'selection' && state?.pendingSelection) {
          const hasNewEvents = Array.isArray(state.newEvents) && state.newEvents.length > 0;
          if (!hasNewEvents && !state.gameOver) {
            return { ready: true, mode: 'selection', pendingSelection: state.pendingSelection };
          }
          return { ready: true, mode: 'selection', state };
        }
        return { ready: true, state, actions: actions.actions ?? [] };
      }
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  if (!sawInMatch) {
    return {
      ready: false,
      timedOut: true,
      inMatch: false,
      inMatchQueue: Boolean(lastPoll?.inMatchQueue),
      state: lastPoll ?? { inMatch: false },
    };
  }
  const [state, actions] = await Promise.all([
    getLiveState({ includeSelfEvents, advanceCursor: true }),
    getLiveActions(),
  ]);
  return { ready: false, timedOut: true, state, actions: actions.actions ?? [] };
}
