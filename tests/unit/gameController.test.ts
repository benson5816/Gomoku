import { describe, expect, it } from 'vitest';
import type {
  AiComputeRequest,
  AiResponse,
  AiSearchResult,
  Color,
  Coord,
  Move,
} from '../../src/engine/types';
import { AiEngineClient } from '../../src/game/aiEngineClient';
import type { WorkerLike } from '../../src/game/aiEngineClient';
import { getBoardMetrics, hitTestBoard } from '../../src/game/boardRenderer';
import {
  AI_ERROR_TOAST,
  FORBIDDEN_TOAST_TITLES,
  NO_LEGAL_HINT_TOAST,
} from '../../src/game/constants';
import {
  GameController,
  computeUndoPopCount,
} from '../../src/game/gameController';
import type {
  AiClientPort,
  PortFactoryParams,
} from '../../src/game/gameController';
import type {
  MoveRequestContext,
  PlayerPort,
  PortMoveResult,
} from '../../src/game/playerPort';
import { AiWorkerPort } from '../../src/game/ports/AiWorkerPort';
import { HumanLocalPort } from '../../src/game/ports/HumanLocalPort';
import type { SoundPort } from '../../src/game/sound';
import { createGameStorage } from '../../src/game/storage';
import type { KeyValueStore } from '../../src/game/storage';

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function createDeferred<T>(): Deferred<T> {
  let resolveFn: (value: T) => void = () => {};
  let rejectFn: (error: unknown) => void = () => {};
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve;
    rejectFn = reject;
  });
  return { promise, resolve: resolveFn, reject: rejectFn };
}

class MemoryStore implements KeyValueStore {
  readonly map = new Map<string, string>();
  getItem(k: string): string | null {
    return this.map.get(k) ?? null;
  }
  setItem(k: string, v: string): void {
    this.map.set(k, v);
  }
  removeItem(k: string): void {
    this.map.delete(k);
  }
}

class FakeSound implements SoundPort {
  muted = false;
  events: string[] = [];
  unlock(): void {
    this.events.push('unlock');
  }
  playStonePlace(color: Color): void {
    this.events.push(`stone:${color}`);
  }
  playForbidden(): void {
    this.events.push('forbidden');
  }
  playWin(): void {
    this.events.push('win');
  }
  playLose(): void {
    this.events.push('lose');
  }
  playDraw(): void {
    this.events.push('draw');
  }
  setMuted(muted: boolean): void {
    this.muted = muted;
  }
  isMuted(): boolean {
    return this.muted;
  }
  dispose(): void {}
}

class FakeAiClient implements AiClientPort {
  nextId = 1;
  cancelledHints: Array<number | undefined> = [];
  cancelledMoves: Array<number | undefined> = [];
  hintQueue: Array<{ ctx: MoveRequestContext; deferred: Deferred<Coord | null> }> = [];

  allocateRequestId(): number {
    return this.nextId++;
  }
  requestHint(ctx: MoveRequestContext): Promise<Coord | null> {
    const deferred = createDeferred<Coord | null>();
    this.hintQueue.push({ ctx, deferred });
    return deferred.promise;
  }
  cancelHint(requestId?: number): void {
    this.cancelledHints.push(requestId);
  }
  requestMove(): Promise<AiSearchResult | null> {
    return Promise.resolve(null);
  }
  cancelMove(requestId?: number): void {
    this.cancelledMoves.push(requestId);
  }
  cancelAll(): void {}
}

class MockAsyncPort implements PlayerPort {
  readonly id: string;
  readonly kind: PlayerPort['kind'];
  readonly label: string;
  readonly requests: Array<{
    ctx: MoveRequestContext;
    deferred: Deferred<PortMoveResult | null>;
  }> = [];
  cancelled: Array<number | undefined> = [];
  disposed = false;

  constructor(id: string, kind: PlayerPort['kind'], label: string) {
    this.id = id;
    this.kind = kind;
    this.label = label;
  }

  requestMove(ctx: MoveRequestContext): Promise<PortMoveResult | null> {
    const deferred = createDeferred<PortMoveResult | null>();
    this.requests.push({ ctx, deferred });
    return deferred.promise;
  }

  cancel(requestId?: number): void {
    this.cancelled.push(requestId);
  }

  dispose(): void {
    this.disposed = true;
    this.cancel();
  }
}

class FakeWorker implements WorkerLike {
  readonly posted: Array<AiComputeRequest | { readonly type: 'cancel'; readonly requestId: number }> = [];
  terminated = false;
  private onMessageFn: ((data: AiResponse) => void) | null = null;
  private onErrorFn: (() => void) | null = null;

  postMessage(
    msg: AiComputeRequest | { readonly type: 'cancel'; readonly requestId: number },
  ): void {
    this.posted.push(msg);
  }
  terminate(): void {
    this.terminated = true;
  }
  setHandlers(handlers: {
    onMessage: (data: AiResponse) => void;
    onError: () => void;
  }): void {
    this.onMessageFn = handlers.onMessage;
    this.onErrorFn = handlers.onError;
  }
  emitMessage(data: AiResponse): void {
    this.onMessageFn?.(data);
  }
  emitError(): void {
    this.onErrorFn?.();
  }
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function makeHarness(store = new MemoryStore()) {
  const storage = createGameStorage(store);
  const sound = new FakeSound();
  const aiClient = new FakeAiClient();
  const createdAiPorts: MockAsyncPort[] = [];
  const createdHumanPorts: HumanLocalPort[] = [];

  const controller = new GameController({
    storage,
    sound,
    aiClient,
    random: () => 0.1,
    forbiddenToastMs: 2600,
    infoToastMs: 3200,
    createPorts: (params: PortFactoryParams) => {
      const human = new HumanLocalPort(`human-${params.humanColor}`, '玩家');
      const ai = new MockAsyncPort(`ai-${params.aiColor}`, 'ai-worker', '電腦');
      createdHumanPorts.push(human);
      createdAiPorts.push(ai);
      return params.humanColor === 'black'
        ? { black: human, white: ai }
        : { black: ai, white: human };
    },
  });

  return {
    store,
    storage,
    sound,
    aiClient,
    controller,
    latestAiPort: () => createdAiPorts[createdAiPorts.length - 1],
    latestHumanPort: () => createdHumanPorts[createdHumanPorts.length - 1],
  };
}

describe('computeUndoPopCount', () => {
  const m = (color: Color, idx: number): Move => ({ row: 0, col: idx, color });

  it('matches the complete undo matrix across phases and sides', () => {
    expect(computeUndoPopCount('menu', 'black', [])).toBe(0);
    expect(computeUndoPopCount('playing', 'black', [])).toBe(0);
    expect(computeUndoPopCount('playing', 'black', [m('black', 0), m('white', 1)])).toBe(2);
    expect(computeUndoPopCount('ai-thinking', 'black', [m('black', 0)])).toBe(1);

    // 執白且盤面僅 AI 第一手時禁用悔棋（F2）
    expect(computeUndoPopCount('ai-thinking', 'white', [])).toBe(0);
    expect(computeUndoPopCount('playing', 'white', [m('black', 0)])).toBe(0);
    expect(
      computeUndoPopCount('ai-thinking', 'white', [m('black', 0), m('white', 1)]),
    ).toBe(1);
    expect(
      computeUndoPopCount('playing', 'white', [
        m('black', 0),
        m('white', 1),
        m('black', 2),
      ]),
    ).toBe(2);

    // 終局悔一步再試：最後一手為玩家退 1 手，為電腦退 2 手
    expect(
      computeUndoPopCount('ended-panel', 'black', [
        m('black', 0),
        m('white', 1),
        m('black', 2),
      ]),
    ).toBe(1);
    expect(
      computeUndoPopCount('ended-viewing', 'black', [
        m('black', 0),
        m('white', 1),
        m('black', 2),
        m('white', 3),
      ]),
    ).toBe(2);
  });
});

describe('AiEngineClient (C5)', () => {
  it('terminates in-flight worker on cancel and creates a fresh worker for next move', async () => {
    const workers: FakeWorker[] = [];
    const client = new AiEngineClient({
      createWorker: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
    });

    const p1 = client.requestMove({
      boardSize: 11,
      cells: new Uint8Array(121),
      ruleMode: 'freestyle',
      color: 'black',
      difficulty: 'easy',
    });
    expect(workers.length).toBe(1);
    const req1 = workers[0].posted[0] as AiComputeRequest;

    client.cancelMove(req1.requestId);
    expect(await p1).toBeNull();
    expect(workers[0].terminated).toBe(true);

    const p2 = client.requestMove({
      boardSize: 11,
      cells: new Uint8Array(121),
      ruleMode: 'freestyle',
      color: 'black',
      difficulty: 'easy',
    });
    expect(workers.length).toBe(2);
    const req2 = workers[1].posted[0] as AiComputeRequest;
    const result: AiSearchResult = {
      move: { row: 5, col: 5 },
      score: 10,
      depth: 2,
      nodes: 5,
      elapsedMs: 3,
    };
    workers[1].emitMessage({
      type: 'result',
      requestId: req2.requestId,
      kind: 'move',
      result,
    });
    expect(await p2).toEqual(result);
    client.dispose();
  });

  it('preempts active hint worker when a move starts and falls back cleanly on worker error', async () => {
    const workers: FakeWorker[] = [];
    const fallbackResult: AiSearchResult = {
      move: { row: 5, col: 6 },
      score: 42,
      depth: 2,
      nodes: 9,
      elapsedMs: 1,
    };
    const client = new AiEngineClient({
      createWorker: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      computeFallback: () => fallbackResult,
    });

    const hintPromise = client.requestHint({
      requestId: client.allocateRequestId(),
      gameEpoch: 1,
      boardSize: 11,
      cells: new Uint8Array(121),
      color: 'black',
      ruleMode: 'freestyle',
      difficulty: 'easy',
      moves: [],
      signal: new AbortController().signal,
    });
    expect(workers.length).toBe(1);

    const movePromise = client.requestMove({
      boardSize: 11,
      cells: new Uint8Array(121),
      ruleMode: 'freestyle',
      color: 'white',
      difficulty: 'easy',
    });
    expect(await hintPromise).toBeNull();
    expect(workers[0].terminated).toBe(true);
    expect(workers.length).toBe(2);

    workers[1].emitError();
    expect(await movePromise).toEqual(fallbackResult);
    expect(workers[1].terminated).toBe(true);
    client.dispose();
  });

  it('uses silent setTimeout fallback when Worker is unavailable', async () => {
    const client = new AiEngineClient({
      createWorker: () => null,
      computeFallback: () => ({
        move: { row: 5, col: 5 },
        score: 0,
        depth: 1,
        nodes: 1,
        elapsedMs: 0,
      }),
    });

    const res = await client.requestMove({
      boardSize: 11,
      cells: new Uint8Array(121),
      ruleMode: 'freestyle',
      color: 'black',
      difficulty: 'beginner',
    });
    expect(res?.move).toEqual({ row: 5, col: 5 });
    client.dispose();
  });
});

describe('AiWorkerPort (C6 / noLegalMoves)', () => {
  it('enforces minimum delay floor and passes through noLegalMoves', async () => {
    const port = new AiWorkerPort({
      id: 'ai-black',
      label: '電腦',
      minDelayMs: 60,
      maxDelayMs: 60,
      rng: () => 0,
      client: {
        requestMove: async () => ({
          move: null,
          score: 0,
          depth: 0,
          nodes: 0,
          elapsedMs: 2,
          noLegalMoves: true,
        }),
        cancelMove: () => {},
      },
    });

    const start = Date.now();
    const res = await port.requestMove({
      requestId: 1,
      gameEpoch: 1,
      boardSize: 11,
      cells: new Uint8Array(121),
      color: 'black',
      ruleMode: 'renju',
      difficulty: 'easy',
      moves: [],
      signal: new AbortController().signal,
    });
    expect(Date.now() - start).toBeGreaterThanOrEqual(45);
    expect(res?.noLegalMoves).toBe(true);
    expect(res?.move).toBeNull();
  });

  it('drops result when aborted during delay floor', async () => {
    const abort = new AbortController();
    const port = new AiWorkerPort({
      id: 'ai-white',
      label: '電腦',
      minDelayMs: 200,
      maxDelayMs: 200,
      client: {
        requestMove: async () => ({
          move: { row: 5, col: 5 },
          score: 0,
          depth: 1,
          nodes: 1,
          elapsedMs: 1,
        }),
        cancelMove: () => {},
      },
    });

    const promise = port.requestMove({
      requestId: 7,
      gameEpoch: 1,
      boardSize: 11,
      cells: new Uint8Array(121),
      color: 'white',
      ruleMode: 'freestyle',
      difficulty: 'easy',
      moves: [],
      signal: abort.signal,
    });
    setTimeout(() => abort.abort(), 20);
    expect(await promise).toBeNull();
  });
});

describe('GameController (A5, C5, F1-F8, G1-G3)', () => {
  it('supports decoupled mock PlayerPort (A5) including async human and AI ports', async () => {
    const blackPort = new MockAsyncPort('remote-black', 'online-socket', '遠端黑方');
    const whitePort = new MockAsyncPort('remote-white', 'ai-worker', '電腦白方');
    const controller = new GameController({
      storage: createGameStorage(new MemoryStore()),
      sound: new FakeSound(),
      aiClient: new FakeAiClient(),
      createPorts: () => ({ black: blackPort, white: whitePort }),
    });

    controller.startNewGame();
    expect(controller.getSnapshot().phase).toBe('ai-thinking');
    expect(blackPort.requests.length).toBe(1);

    blackPort.requests[0].deferred.resolve({
      requestId: blackPort.requests[0].ctx.requestId,
      move: { row: 5, col: 5 },
    });
    await flushMicrotasks();

    expect(controller.getSnapshot().moves).toEqual([
      { row: 5, col: 5, color: 'black' },
    ]);
    expect(whitePort.requests.length).toBe(1);
    controller.dispose();
  });

  it('handles white-second opening move with undo disabled until white plays (F2)', async () => {
    const h = makeHarness();
    h.controller.selectMenuSide('white');
    h.controller.startNewGame();

    expect(h.controller.getSnapshot().phase).toBe('ai-thinking');
    expect(h.controller.getSnapshot().canUndo).toBe(false);

    const openReq = h.latestAiPort().requests[0];
    openReq.deferred.resolve({
      requestId: openReq.ctx.requestId,
      move: { row: 5, col: 5 },
    });
    await flushMicrotasks();

    expect(h.controller.getSnapshot().phase).toBe('playing');
    expect(h.controller.getSnapshot().moves).toEqual([
      { row: 5, col: 5, color: 'black' },
    ]);
    expect(h.controller.getSnapshot().canUndo).toBe(false);
    h.controller.undo();
    expect(h.controller.getSnapshot().moves.length).toBe(1);

    expect(h.controller.attemptHumanMove({ row: 5, col: 6 }).accepted).toBe(true);
    expect(h.controller.getSnapshot().phase).toBe('ai-thinking');
    expect(h.controller.getSnapshot().canUndo).toBe(true);
    h.controller.dispose();
  });

  it('discards stale AI moves and hints after undo/restart (C5, F3, F4)', async () => {
    const h = makeHarness();
    h.controller.startNewGame();

    // Hint 請求後於回傳前落子 -> 應自動清除並丟棄過期提示
    h.controller.requestHint();
    expect(h.controller.getSnapshot().hintLoading).toBe(true);
    const hint1 = h.aiClient.hintQueue[0];

    expect(h.controller.attemptHumanMove({ row: 5, col: 5 }).accepted).toBe(true);
    expect(h.aiClient.cancelledHints.length).toBe(1);
    expect(h.controller.getSnapshot().hintLoading).toBe(false);

    hint1.deferred.resolve({ row: 2, col: 2 });
    await flushMicrotasks();
    expect(h.controller.getSnapshot().hintMove).toBeNull();

    // AI 思考中悔棋 -> 取消並退 1 手，過期回應被忽略
    const staleAiReq = h.latestAiPort().requests[0];
    h.controller.undo();
    expect(h.controller.getSnapshot().phase).toBe('playing');
    expect(h.controller.getSnapshot().moves.length).toBe(0);

    staleAiReq.deferred.resolve({
      requestId: staleAiReq.ctx.requestId,
      move: { row: 5, col: 6 },
    });
    await flushMicrotasks();
    expect(h.controller.getSnapshot().moves.length).toBe(0);

    // 正常提示回傳 null -> 顯示無合法提示訊息
    h.controller.requestHint();
    h.aiClient.hintQueue[1].deferred.resolve(null);
    await flushMicrotasks();
    expect(h.controller.getSnapshot().infoToast?.text).toBe(NO_LEGAL_HINT_TOAST);
    h.controller.dispose();
  });

  it('blocks Renju forbidden move without losing or consuming HumanLocalPort (F6)', async () => {
    const h = makeHarness();
    h.controller.selectMenuDifficulty('advanced');
    h.controller.selectMenuRule('renju');
    h.controller.startNewGame();

    const playPair = async (b: Coord, w: Coord) => {
      expect(h.controller.attemptHumanMove(b).accepted).toBe(true);
      const req = h.latestAiPort().requests[h.latestAiPort().requests.length - 1];
      req.deferred.resolve({ requestId: req.ctx.requestId, move: w });
      await flushMicrotasks();
    };

    await playPair({ row: 7, col: 5 }, { row: 0, col: 0 });
    await playPair({ row: 7, col: 6 }, { row: 0, col: 1 });
    await playPair({ row: 5, col: 7 }, { row: 0, col: 2 });
    await playPair({ row: 6, col: 7 }, { row: 0, col: 3 });

    const movesBefore = h.controller.getSnapshot().moves.length;
    const outcome = h.controller.attemptHumanMove({ row: 7, col: 7 });
    expect(outcome).toEqual({
      accepted: false,
      reason: 'forbidden',
      forbiddenReason: 'double-three',
    });
    expect(h.controller.getSnapshot().phase).toBe('playing');
    expect(h.controller.getSnapshot().moves.length).toBe(movesBefore);
    expect(h.controller.getSnapshot().forbiddenToast?.title).toBe(
      FORBIDDEN_TOAST_TITLES['double-three'],
    );
    expect(h.sound.events).toContain('forbidden');

    // 之後仍可正常改下其他合法位置
    expect(h.controller.attemptHumanMove({ row: 7, col: 8 }).accepted).toBe(true);
    expect(h.controller.getSnapshot().forbiddenToast).toBeNull();
    h.controller.dispose();
  });

  it('enforces restart confirmation only when moves >= 2 (F7)', async () => {
    const h = makeHarness();
    h.controller.startNewGame();
    const firstGameId = h.controller.getSnapshot().gameId;

    // 1 手時直接重來不彈出確認框
    h.controller.attemptHumanMove({ row: 5, col: 5 });
    h.controller.requestRestart();
    expect(h.controller.getSnapshot().confirmDialog).toBeNull();
    expect(h.controller.getSnapshot().moves.length).toBe(0);
    expect(h.controller.getSnapshot().gameId).not.toBe(firstGameId);

    // 滿 2 手以上需防誤觸確認
    h.controller.attemptHumanMove({ row: 5, col: 5 });
    const req = h.latestAiPort().requests[h.latestAiPort().requests.length - 1];
    req.deferred.resolve({
      requestId: req.ctx.requestId,
      move: { row: 5, col: 6 },
    });
    await flushMicrotasks();

    h.controller.requestRestart();
    expect(h.controller.getSnapshot().confirmDialog).toBe('restart');
    h.controller.cancelDialog();
    expect(h.controller.getSnapshot().confirmDialog).toBeNull();
    expect(h.controller.getSnapshot().moves.length).toBe(2);

    h.controller.requestRestart();
    h.controller.confirmAction();
    expect(h.controller.getSnapshot().moves.length).toBe(0);
    h.controller.dispose();
  });

  it('handles noLegalMoves as safe draw endgame with Traditional Chinese toast', async () => {
    const h = makeHarness();
    h.controller.startNewGame();
    h.controller.attemptHumanMove({ row: 5, col: 5 });

    const req = h.latestAiPort().requests[0];
    req.deferred.resolve({
      requestId: req.ctx.requestId,
      move: null,
      noLegalMoves: true,
    });
    await flushMicrotasks();

    const snap = h.controller.getSnapshot();
    expect(snap.phase).toBe('ended-panel');
    expect(snap.winner).toBeNull();
    expect(snap.endReason).toBe('no-legal-move');
    expect(snap.infoToast).toBeNull();
    expect(snap.stats.byDifficulty.beginner.draws).toBe(1);
    expect(h.storage.loadActiveGame()).toBeNull();
    expect(h.sound.events).toContain('draw');
    h.controller.dispose();
  });

  it('prevents duplicate stats counting on retryUndo even across simulated reload (F8, G2)', async () => {
    const h = makeHarness();
    h.controller.startNewGame();

    const playPair = async (b: Coord, w: Coord) => {
      expect(h.controller.attemptHumanMove(b).accepted).toBe(true);
      const req = h.latestAiPort().requests[h.latestAiPort().requests.length - 1];
      req.deferred.resolve({ requestId: req.ctx.requestId, move: w });
      await flushMicrotasks();
    };

    await playPair({ row: 5, col: 2 }, { row: 0, col: 0 });
    await playPair({ row: 5, col: 3 }, { row: 0, col: 1 });
    await playPair({ row: 5, col: 4 }, { row: 0, col: 2 });
    await playPair({ row: 5, col: 5 }, { row: 0, col: 3 });

    expect(h.controller.attemptHumanMove({ row: 5, col: 6 }).accepted).toBe(true);
    expect(h.controller.getSnapshot().phase).toBe('ended-panel');
    expect(h.controller.getSnapshot().winner).toBe('black');
    expect(h.controller.getSnapshot().winLine?.length).toBe(5);
    expect(h.controller.getSnapshot().stats.byDifficulty.beginner.wins).toBe(1);
    expect(h.storage.loadActiveGame()).toBeNull();

    // 檢視棋盤與重新打開結果面板
    h.controller.viewBoard();
    expect(h.controller.getSnapshot().phase).toBe('ended-viewing');
    h.controller.showResultPanel();
    expect(h.controller.getSnapshot().phase).toBe('ended-panel');

    const originalGameId = h.controller.getSnapshot().gameId;
    h.controller.retryUndo();
    expect(h.controller.getSnapshot().phase).toBe('playing');
    expect(h.controller.getSnapshot().moves.length).toBe(8);
    expect(h.controller.getSnapshot().statsRecorded).toBe(true);
    expect(h.controller.getSnapshot().gameId).toBe(originalGameId);
    expect(h.storage.loadActiveGame()?.statsRecorded).toBe(true);
    h.controller.dispose();

    // 模擬頁面重整：新實例共用相同 storage，續局後再獲勝仍不得重複累加戰績
    const reloaded = makeHarness(h.store);
    expect(reloaded.controller.getSnapshot().savedGame?.statsRecorded).toBe(true);
    expect(reloaded.controller.resumeSavedGame()).toBe(true);
    expect(reloaded.controller.attemptHumanMove({ row: 5, col: 6 }).accepted).toBe(true);
    expect(reloaded.controller.getSnapshot().phase).toBe('ended-panel');
    expect(reloaded.controller.getSnapshot().stats.byDifficulty.beginner.wins).toBe(1);
    expect(reloaded.storage.loadActiveGame()).toBeNull();

    // 清除戰績需確認
    reloaded.controller.requestClearStats();
    expect(reloaded.controller.getSnapshot().confirmDialog).toBe('clear-stats');
    reloaded.controller.confirmAction();
    expect(reloaded.controller.getSnapshot().stats.byDifficulty.beginner.wins).toBe(0);
    reloaded.controller.dispose();
  });

  it('auto-resumes AI turn when saved game ends on human move (G1) and persists prefs (F5, G3)', async () => {
    const h = makeHarness();
    h.controller.toggleMute();
    h.controller.toggleMoveNumbers();
    expect(h.storage.loadPrefs().muted).toBe(true);
    expect(h.storage.loadPrefs().showMoveNumbers).toBe(true);
    expect(h.sound.isMuted()).toBe(true);

    h.controller.startNewGame();
    h.controller.attemptHumanMove({ row: 5, col: 5 });
    expect(h.storage.loadActiveGame()?.moves.length).toBe(1);
    h.controller.dispose();

    const reloaded = makeHarness(h.store);
    expect(reloaded.controller.getSnapshot().prefs.muted).toBe(true);
    expect(reloaded.controller.getSnapshot().prefs.showMoveNumbers).toBe(true);
    expect(reloaded.controller.resumeSavedGame()).toBe(true);
    expect(reloaded.controller.getSnapshot().phase).toBe('ai-thinking');
    expect(reloaded.latestAiPort().requests.length).toBe(1);

    // 確認「再來一局」於 random 下重抽執色
    const randomSideHarness = makeHarness();
    let roll = 0.1;
    const randCtrl = new GameController({
      storage: randomSideHarness.storage,
      sound: randomSideHarness.sound,
      aiClient: randomSideHarness.aiClient,
      random: () => roll,
      createPorts: (params) => {
        const human = new HumanLocalPort(`h-${params.humanColor}`, '玩家');
        const ai = new MockAsyncPort(`ai-${params.aiColor}`, 'ai-worker', '電腦');
        return params.humanColor === 'black'
          ? { black: human, white: ai }
          : { black: ai, white: human };
      },
    });
    randCtrl.selectMenuSide('random');
    randCtrl.startNewGame();
    expect(randCtrl.getSnapshot().humanColor).toBe('black');
    roll = 0.9;
    randCtrl.playAgain();
    expect(randCtrl.getSnapshot().humanColor).toBe('white');
    randCtrl.dispose();
    reloaded.controller.dispose();
  });

  it('switches to fallback once when Worker posts { type: error } and resolves null if fallback throws', async () => {
    const workers: FakeWorker[] = [];
    const fallbackResult: AiSearchResult = {
      move: { row: 5, col: 4 },
      score: 12,
      depth: 1,
      nodes: 3,
      elapsedMs: 1,
    };
    const client = new AiEngineClient({
      createWorker: () => {
        const w = new FakeWorker();
        workers.push(w);
        return w;
      },
      computeFallback: () => fallbackResult,
    });

    const p1 = client.requestMove({
      boardSize: 11,
      cells: new Uint8Array(121),
      ruleMode: 'freestyle',
      color: 'black',
      difficulty: 'easy',
    });
    const req1 = workers[0].posted[0] as AiComputeRequest;
    workers[0].emitMessage({ type: 'error', requestId: req1.requestId, message: 'boom' });
    expect(workers[0].terminated).toBe(true);
    expect(await p1).toEqual(fallbackResult);
    client.dispose();

    const workers2: FakeWorker[] = [];
    const doubleFaultClient = new AiEngineClient({
      createWorker: () => {
        const w = new FakeWorker();
        workers2.push(w);
        return w;
      },
      computeFallback: () => {
        throw new Error('fallback boom');
      },
    });
    const p2 = doubleFaultClient.requestMove({
      boardSize: 11,
      cells: new Uint8Array(121),
      ruleMode: 'freestyle',
      color: 'black',
      difficulty: 'easy',
    });
    const req2 = workers2[0].posted[0] as AiComputeRequest;
    workers2[0].emitMessage({ type: 'error', requestId: req2.requestId, message: 'worker boom' });
    expect(await p2).toBeNull();
    doubleFaultClient.dispose();
  });

  it('recovers cleanly from AI null/reject/occupied double-faults and clears state on returnToMenu', async () => {
    // 1. Mid-game AI null result exits ai-thinking, reverts last human move, shows toast, and allows replay.
    const h1 = makeHarness();
    h1.controller.startNewGame();
    expect(h1.controller.attemptHumanMove({ row: 5, col: 5 }).accepted).toBe(true);
    expect(h1.controller.getSnapshot().phase).toBe('ai-thinking');
    const aiReq1 = h1.latestAiPort().requests[0];
    aiReq1.deferred.resolve(null);
    await flushMicrotasks();

    expect(h1.controller.getSnapshot().phase).toBe('playing');
    expect(h1.controller.getSnapshot().moves.length).toBe(0);
    expect(h1.controller.getSnapshot().nextColor).toBe('black');
    expect(h1.controller.getSnapshot().canUndo).toBe(false);
    expect(h1.controller.getSnapshot().infoToast?.text).toBe(AI_ERROR_TOAST);
    expect(h1.storage.loadActiveGame()).toBeNull();
    expect(h1.controller.attemptHumanMove({ row: 5, col: 5 }).accepted).toBe(true);
    h1.controller.dispose();

    // 2. Mid-game illegal/occupied AI move also exits ai-thinking safely.
    const h2 = makeHarness();
    h2.controller.startNewGame();
    h2.controller.attemptHumanMove({ row: 5, col: 5 });
    const aiReq2 = h2.latestAiPort().requests[0];
    aiReq2.deferred.resolve({ requestId: aiReq2.ctx.requestId, move: { row: 5, col: 5 } });
    await flushMicrotasks();
    expect(h2.controller.getSnapshot().phase).toBe('playing');
    expect(h2.controller.getSnapshot().infoToast?.text).toBe(AI_ERROR_TOAST);
    h2.controller.dispose();

    // 3. White opening move 0 double-fault returns safely to menu with toast and cleared metadata.
    const h3 = makeHarness();
    h3.controller.selectMenuSide('white');
    h3.controller.startNewGame();
    expect(h3.controller.getSnapshot().phase).toBe('ai-thinking');
    const aiReq3 = h3.latestAiPort().requests[0];
    aiReq3.deferred.resolve(null);
    await flushMicrotasks();
    expect(h3.controller.getSnapshot().phase).toBe('menu');
    expect(h3.controller.getSnapshot().moves).toEqual([]);
    expect(h3.controller.getSnapshot().gameId).toBeNull();
    expect(h3.controller.getSnapshot().infoToast?.text).toBe(AI_ERROR_TOAST);
    h3.controller.dispose();

    // 4. Rejecting AI port recovers cleanly instead of remaining stuck.
    const h4 = makeHarness();
    h4.controller.startNewGame();
    h4.controller.attemptHumanMove({ row: 5, col: 5 });
    h4.latestAiPort().requests[0].deferred.reject(new Error('port crash'));
    await flushMicrotasks();
    expect(h4.controller.getSnapshot().phase).toBe('playing');
    expect(h4.controller.getSnapshot().infoToast?.text).toBe(AI_ERROR_TOAST);
    h4.controller.dispose();

    // 5. returnToMenu() resets moves, gameId, winner, endReason, winLine, and statsRecorded.
    const h5 = makeHarness();
    h5.controller.startNewGame();
    h5.controller.attemptHumanMove({ row: 5, col: 5 });
    expect(h5.controller.getSnapshot().moves.length).toBe(1);
    expect(h5.controller.getSnapshot().gameId).not.toBeNull();
    h5.controller.returnToMenu();
    const menuSnap = h5.controller.getSnapshot();
    expect(menuSnap.phase).toBe('menu');
    expect(menuSnap.moves).toEqual([]);
    expect(menuSnap.gameId).toBeNull();
    expect(menuSnap.winner).toBeNull();
    expect(menuSnap.endReason).toBeNull();
    expect(menuSnap.winLine).toBeNull();
    expect(menuSnap.statsRecorded).toBe(false);
    h5.controller.dispose();
  });

  it('hitTestBoard clamps edge taps inside 0.55*cellSize margin and rejects outside or NaN', () => {
    for (const [size, px] of [
      [11, 336],
      [11, 366],
      [15, 366],
      [15, 680],
    ] as const) {
      const m = getBoardMetrics(size, px);
      const insideMin = hitTestBoard(
        m.padding - 0.52 * m.cellSize,
        m.padding - 0.52 * m.cellSize,
        size,
        px,
      );
      expect(insideMin).toEqual({ row: 0, col: 0 });
      expect(Object.is(insideMin?.row, 0)).toBe(true);
      expect(Object.is(insideMin?.col, 0)).toBe(true);

      const insideMax = hitTestBoard(
        px - m.padding + 0.52 * m.cellSize,
        px - m.padding + 0.52 * m.cellSize,
        size,
        px,
      );
      expect(insideMax).toEqual({ row: size - 1, col: size - 1 });

      expect(hitTestBoard(m.padding - 0.58 * m.cellSize, m.padding, size, px)).toBeNull();
      expect(hitTestBoard(m.padding, px - m.padding + 0.58 * m.cellSize, size, px)).toBeNull();
      expect(hitTestBoard(Number.NaN, m.padding, size, px)).toBeNull();
    }
  });

  it('storage normalizes -0 coordinates when parsing saved moves', () => {
    const store = new MemoryStore();
    store.setItem(
      'gomoku:v1:active-game',
      '{"version":1,"gameId":"g-neg-zero","difficulty":"beginner","boardSize":11,"ruleMode":"freestyle","sideChoice":"black","humanColor":"black","moves":[{"row":-0,"col":-0,"color":"black"}],"statsRecorded":false,"updatedAt":1}',
    );
    const storage = createGameStorage(store);
    const loaded = storage.loadActiveGame();
    expect(loaded).not.toBeNull();
    expect(Object.is(loaded?.moves[0].row, 0)).toBe(true);
    expect(Object.is(loaded?.moves[0].col, 0)).toBe(true);
  });
});
