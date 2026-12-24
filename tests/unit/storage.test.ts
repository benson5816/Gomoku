import { describe, expect, it } from 'vitest';
import type { Move } from '../../src/engine/types';
import {
  STORAGE_KEY_ACTIVE_GAME,
  STORAGE_KEY_PREFS,
  STORAGE_KEY_STATS,
  STORAGE_SCHEMA_VERSION,
  createDefaultPrefs,
  createEmptyStats,
  createGameStorage,
} from '../../src/game/storage';
import type {
  ActiveGameSnapshot,
  KeyValueStore,
} from '../../src/game/storage';

class MemoryStore implements KeyValueStore {
  readonly data = new Map<string, string>();
  failGet = false;
  failSet = false;
  failRemove = false;

  getItem(key: string): string | null {
    if (this.failGet) throw new Error('SecurityError: getItem blocked');
    return this.data.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.failSet) throw new Error('QuotaExceededError: setItem blocked');
    this.data.set(key, value);
  }

  removeItem(key: string): void {
    if (this.failRemove) throw new Error('SecurityError: removeItem blocked');
    this.data.delete(key);
  }
}

function makeActiveGame(
  overrides: Partial<ActiveGameSnapshot> = {},
): ActiveGameSnapshot {
  const moves: Move[] = [
    { row: 5, col: 5, color: 'black' },
    { row: 5, col: 6, color: 'white' },
    { row: 6, col: 5, color: 'black' },
    { row: 6, col: 6, color: 'white' },
  ];
  return {
    version: STORAGE_SCHEMA_VERSION,
    gameId: 'game-001',
    difficulty: 'beginner',
    boardSize: 11,
    ruleMode: 'freestyle',
    sideChoice: 'black',
    humanColor: 'black',
    moves,
    statsRecorded: false,
    updatedAt: 1700000000000,
    ...overrides,
  };
}

/** 構造 11×11 確定無五連的滿盤和局落子序列（共 121 手）。 */
function build11x11DrawMoves(): Move[] {
  // 2×1 交錯磚紋：(row + floor(col / 2)) % 2 決定顏色，但對角線可能成 5，
  // 改以每 2 列翻轉一次相位，確保任意方向連續同色皆 < 5。
  const blacks: Array<{ row: number; col: number }> = [];
  const whites: Array<{ row: number; col: number }> = [];
  for (let row = 0; row < 11; row++) {
    for (let col = 0; col < 11; col++) {
      const band = Math.floor(row / 2);
      const isBlack = (band + col) % 2 === 0;
      if (isBlack) {
        blacks.push({ row, col });
      } else {
        whites.push({ row, col });
      }
    }
  }
  const moves: Move[] = [];
  let bi = 0;
  let wi = 0;
  while (bi < blacks.length || wi < whites.length) {
    if (moves.length % 2 === 0 && bi < blacks.length) {
      moves.push({ ...blacks[bi++], color: 'black' });
    } else if (wi < whites.length) {
      moves.push({ ...whites[wi++], color: 'white' });
    } else {
      break;
    }
  }
  return moves;
}

describe('storage', () => {
  it('returns clean defaults when storage is empty', () => {
    const storage = createGameStorage(new MemoryStore());
    expect(storage.loadActiveGame()).toBeNull();
    expect(storage.loadStats()).toEqual(createEmptyStats());
    expect(storage.loadPrefs()).toEqual(createDefaultPrefs());
  });

  it('round-trips valid active game, stats, and prefs', () => {
    const backing = new MemoryStore();
    const storage = createGameStorage(backing);
    const active = makeActiveGame({
      difficulty: 'advanced',
      boardSize: 15,
      ruleMode: 'renju',
      statsRecorded: true,
      moves: [
        { row: 7, col: 7, color: 'black' },
        { row: 7, col: 8, color: 'white' },
        { row: 8, col: 7, color: 'black' },
        { row: 8, col: 8, color: 'white' },
      ],
    });
    const stats = createEmptyStats();
    const nextStats = {
      ...stats,
      byDifficulty: {
        ...stats.byDifficulty,
        advanced: { wins: 3, losses: 1, draws: 2 },
      },
    };
    const prefs = {
      ...createDefaultPrefs(),
      muted: true,
      showMoveNumbers: true,
      lastDifficulty: 'master' as const,
      lastSideChoice: 'random' as const,
      lastRuleMode: 'renju' as const,
    };

    storage.saveActiveGame(active);
    storage.saveStats(nextStats);
    storage.savePrefs(prefs);

    expect(storage.loadActiveGame()).toEqual(active);
    expect(storage.loadStats()).toEqual(nextStats);
    expect(storage.loadPrefs()).toEqual(prefs);

    // 清除續局不影響戰績與偏好設定
    storage.saveActiveGame(null);
    expect(storage.loadActiveGame()).toBeNull();
    expect(storage.loadStats()).toEqual(nextStats);
    expect(storage.loadPrefs()).toEqual(prefs);
  });

  it('clears corrupt JSON active game without touching stats or prefs', () => {
    const backing = new MemoryStore();
    const storage = createGameStorage(backing);
    const stats = {
      ...createEmptyStats(),
      byDifficulty: {
        ...createEmptyStats().byDifficulty,
        beginner: { wins: 2, losses: 0, draws: 1 },
      },
    };
    storage.saveStats(stats);
    backing.data.set(STORAGE_KEY_ACTIVE_GAME, '{broken json');

    expect(storage.loadActiveGame()).toBeNull();
    expect(backing.data.has(STORAGE_KEY_ACTIVE_GAME)).toBe(false);
    expect(storage.loadStats()).toEqual(stats);
  });

  it('rejects and clears mismatched boardSize, wrong version, and invalid moves', () => {
    const backing = new MemoryStore();
    const storage = createGameStorage(backing);

    const invalidPayloads: unknown[] = [
      { ...makeActiveGame(), version: 99 },
      { ...makeActiveGame(), gameId: '' },
      { ...makeActiveGame(), difficulty: 'beginner', boardSize: 15 },
      { ...makeActiveGame(), difficulty: 'master', boardSize: 11 },
      { ...makeActiveGame(), moves: [] },
      // 白棋搶先
      { ...makeActiveGame(), moves: [{ row: 5, col: 5, color: 'white' }] },
      // 重複座標
      {
        ...makeActiveGame(),
        moves: [
          { row: 5, col: 5, color: 'black' },
          { row: 5, col: 5, color: 'white' },
        ],
      },
      // 超出邊界
      { ...makeActiveGame(), moves: [{ row: 11, col: 0, color: 'black' }] },
      // 連續兩手黑棋
      {
        ...makeActiveGame(),
        moves: [
          { row: 5, col: 5, color: 'black' },
          { row: 5, col: 6, color: 'black' },
        ],
      },
      // 專業禁手存檔包含黑棋三三禁手
      {
        ...makeActiveGame({
          difficulty: 'advanced',
          boardSize: 15,
          ruleMode: 'renju',
        }),
        moves: [
          { row: 7, col: 5, color: 'black' },
          { row: 0, col: 0, color: 'white' },
          { row: 7, col: 6, color: 'black' },
          { row: 0, col: 1, color: 'white' },
          { row: 5, col: 7, color: 'black' },
          { row: 0, col: 2, color: 'white' },
          { row: 6, col: 7, color: 'black' },
          { row: 0, col: 3, color: 'white' },
          { row: 7, col: 7, color: 'black' },
        ],
      },
    ];

    for (const payload of invalidPayloads) {
      backing.data.set(STORAGE_KEY_ACTIVE_GAME, JSON.stringify(payload));
      expect(storage.loadActiveGame()).toBeNull();
      expect(backing.data.has(STORAGE_KEY_ACTIVE_GAME)).toBe(false);
    }
  });

  it('rejects and clears already-won active game during replay', () => {
    const backing = new MemoryStore();
    const storage = createGameStorage(backing);
    const wonMoves: Move[] = [
      { row: 5, col: 2, color: 'black' },
      { row: 0, col: 0, color: 'white' },
      { row: 5, col: 3, color: 'black' },
      { row: 0, col: 1, color: 'white' },
      { row: 5, col: 4, color: 'black' },
      { row: 0, col: 2, color: 'white' },
      { row: 5, col: 5, color: 'black' },
      { row: 0, col: 3, color: 'white' },
      { row: 5, col: 6, color: 'black' },
    ];
    backing.data.set(
      STORAGE_KEY_ACTIVE_GAME,
      JSON.stringify(makeActiveGame({ moves: wonMoves })),
    );

    expect(storage.loadActiveGame()).toBeNull();
    expect(backing.data.has(STORAGE_KEY_ACTIVE_GAME)).toBe(false);
  });

  it('rejects and clears already-drawn full board active game', () => {
    const backing = new MemoryStore();
    const storage = createGameStorage(backing);
    const drawMoves = build11x11DrawMoves();
    expect(drawMoves.length).toBe(121);

    backing.data.set(
      STORAGE_KEY_ACTIVE_GAME,
      JSON.stringify(makeActiveGame({ moves: drawMoves })),
    );
    expect(storage.loadActiveGame()).toBeNull();
    expect(backing.data.has(STORAGE_KEY_ACTIVE_GAME)).toBe(false);
  });

  it('falls back transparently to in-memory Map when localStorage throws', () => {
    const throwingStore = new MemoryStore();
    throwingStore.failGet = true;
    throwingStore.failSet = true;
    throwingStore.failRemove = true;

    const storage = createGameStorage(throwingStore);
    const active = makeActiveGame();
    expect(() => storage.saveActiveGame(active)).not.toThrow();
    expect(storage.loadActiveGame()).toEqual(active);

    const prefs = { ...createDefaultPrefs(), muted: true };
    expect(() => storage.savePrefs(prefs)).not.toThrow();
    expect(storage.loadPrefs()).toEqual(prefs);

    expect(() => storage.saveActiveGame(null)).not.toThrow();
    expect(storage.loadActiveGame()).toBeNull();
  });

  it('reads latest in-memory value instead of stale store entry after write/remove failure', () => {
    const store = new MemoryStore();
    const storage = createGameStorage(store);
    const oldGame = makeActiveGame({ gameId: 'old-game' });
    const newGame = makeActiveGame({
      gameId: 'new-game',
      moves: [
        { row: 5, col: 5, color: 'black' },
        { row: 5, col: 6, color: 'white' },
      ],
    });

    storage.saveActiveGame(oldGame);
    expect(storage.loadActiveGame()?.gameId).toBe('old-game');

    // 寫入配額已滿時仍應讀到新盤面
    store.failSet = true;
    storage.saveActiveGame(newGame);
    expect(storage.loadActiveGame()?.gameId).toBe('new-game');

    // 移除失敗時不應再讀到舊存檔
    store.failRemove = true;
    storage.saveActiveGame(null);
    expect(storage.loadActiveGame()).toBeNull();
  });

  it('sanitizes partial corrupt stats and prefs safely', () => {
    const backing = new MemoryStore();
    const storage = createGameStorage(backing);
    backing.data.set(
      STORAGE_KEY_STATS,
      JSON.stringify({
        version: STORAGE_SCHEMA_VERSION,
        byDifficulty: {
          beginner: { wins: 4, losses: -2, draws: 'bad' },
          easy: { wins: 1.9, losses: Infinity, draws: 2 },
        },
      }),
    );
    backing.data.set(
      STORAGE_KEY_PREFS,
      JSON.stringify({
        version: STORAGE_SCHEMA_VERSION,
        muted: true,
        showMoveNumbers: 'nope',
        lastDifficulty: 'unknown',
        lastSideChoice: 'white',
        lastRuleMode: 'renju',
      }),
    );

    expect(storage.loadStats().byDifficulty).toEqual({
      beginner: { wins: 4, losses: 0, draws: 0 },
      easy: { wins: 1, losses: 0, draws: 2 },
      advanced: { wins: 0, losses: 0, draws: 0 },
      master: { wins: 0, losses: 0, draws: 0 },
    });
    expect(storage.loadPrefs()).toEqual({
      version: STORAGE_SCHEMA_VERSION,
      muted: true,
      showMoveNumbers: false,
      lastDifficulty: 'beginner',
      lastSideChoice: 'white',
      lastRuleMode: 'renju',
    });
  });
});
