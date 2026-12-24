import { applyMove, createGameState } from '../engine/rules';
import { DIFFICULTY_BOARD_SIZE } from '../engine/types';
import type {
  BoardSize,
  Color,
  Difficulty,
  Move,
  PlayerSideChoice,
  RuleMode,
} from '../engine/types';

export const STORAGE_SCHEMA_VERSION = 1 as const;
export const STORAGE_KEY_ACTIVE_GAME = 'gomoku:v1:active-game';
export const STORAGE_KEY_STATS = 'gomoku:v1:stats';
export const STORAGE_KEY_PREFS = 'gomoku:v1:prefs';

export type SideChoice = PlayerSideChoice;

export interface ActiveGameSnapshot {
  readonly version: typeof STORAGE_SCHEMA_VERSION;
  readonly gameId: string;
  readonly difficulty: Difficulty;
  readonly boardSize: BoardSize;
  readonly ruleMode: RuleMode;
  readonly sideChoice: PlayerSideChoice;
  readonly humanColor: Color;
  readonly moves: readonly Move[];
  readonly statsRecorded: boolean;
  readonly updatedAt: number;
}

export interface DifficultyStats {
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
}

export interface StatsSnapshot {
  readonly version: typeof STORAGE_SCHEMA_VERSION;
  readonly byDifficulty: Readonly<Record<Difficulty, DifficultyStats>>;
}

export interface PrefsSnapshot {
  readonly version: typeof STORAGE_SCHEMA_VERSION;
  readonly muted: boolean;
  readonly showMoveNumbers: boolean;
  readonly lastDifficulty: Difficulty;
  readonly lastSideChoice: PlayerSideChoice;
  readonly lastRuleMode: RuleMode;
}

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface GameStorage {
  loadActiveGame(): ActiveGameSnapshot | null;
  saveActiveGame(snapshot: ActiveGameSnapshot | null): void;
  loadStats(): StatsSnapshot;
  saveStats(stats: StatsSnapshot): void;
  loadPrefs(): PrefsSnapshot;
  savePrefs(prefs: PrefsSnapshot): void;
}

const VALID_DIFFICULTIES: readonly Difficulty[] = [
  'beginner',
  'easy',
  'advanced',
  'master',
];
const VALID_SIDE_CHOICES: readonly PlayerSideChoice[] = [
  'black',
  'white',
  'random',
];
const VALID_RULE_MODES: readonly RuleMode[] = ['freestyle', 'renju'];
const VALID_COLORS: readonly Color[] = ['black', 'white'];

export function createEmptyDifficultyStats(): DifficultyStats {
  return { wins: 0, losses: 0, draws: 0 };
}

export function createEmptyStats(): StatsSnapshot {
  return {
    version: STORAGE_SCHEMA_VERSION,
    byDifficulty: {
      beginner: createEmptyDifficultyStats(),
      easy: createEmptyDifficultyStats(),
      advanced: createEmptyDifficultyStats(),
      master: createEmptyDifficultyStats(),
    },
  };
}

export function createDefaultPrefs(): PrefsSnapshot {
  return {
    version: STORAGE_SCHEMA_VERSION,
    muted: false,
    showMoveNumbers: false,
    lastDifficulty: 'beginner',
    lastSideChoice: 'black',
    lastRuleMode: 'freestyle',
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isDifficulty(value: unknown): value is Difficulty {
  return typeof value === 'string' && (VALID_DIFFICULTIES as readonly string[]).includes(value);
}

function isSideChoice(value: unknown): value is PlayerSideChoice {
  return typeof value === 'string' && (VALID_SIDE_CHOICES as readonly string[]).includes(value);
}

function isRuleMode(value: unknown): value is RuleMode {
  return typeof value === 'string' && (VALID_RULE_MODES as readonly string[]).includes(value);
}

function isColor(value: unknown): value is Color {
  return typeof value === 'string' && (VALID_COLORS as readonly string[]).includes(value);
}

function sanitizeNonNegInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return 0;
  }
  return Math.floor(value);
}

function resolveBrowserLocalStorage(): KeyValueStore | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

function validateAndReplayActiveGame(raw: unknown): ActiveGameSnapshot | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.version !== STORAGE_SCHEMA_VERSION) return null;
  if (typeof raw.gameId !== 'string' || raw.gameId.trim().length === 0) return null;
  if (!isDifficulty(raw.difficulty)) return null;

  const expectedBoardSize = DIFFICULTY_BOARD_SIZE[raw.difficulty];
  if (raw.boardSize !== expectedBoardSize) return null;
  if (!isRuleMode(raw.ruleMode)) return null;
  if (!isSideChoice(raw.sideChoice)) return null;
  if (!isColor(raw.humanColor)) return null;
  if (typeof raw.statsRecorded !== 'boolean') return null;
  if (typeof raw.updatedAt !== 'number' || !Number.isFinite(raw.updatedAt) || raw.updatedAt < 0) {
    return null;
  }
  if (!Array.isArray(raw.moves) || raw.moves.length === 0) return null;

  let gameState = createGameState(expectedBoardSize, raw.ruleMode);
  const replayedMoves: Move[] = [];

  for (const item of raw.moves) {
    if (!isPlainRecord(item)) return null;
    if (
      typeof item.row !== 'number' ||
      typeof item.col !== 'number' ||
      !Number.isInteger(item.row) ||
      !Number.isInteger(item.col)
    ) {
      return null;
    }
    if (!isColor(item.color) || item.color !== gameState.nextColor) {
      return null;
    }
    const row = item.row || 0;
    const col = item.col || 0;
    const result = applyMove(gameState, row, col);
    if (!result.ok) {
      return null;
    }
    gameState = result.state;
    replayedMoves.push({ row, col, color: item.color });
  }

  // 已分出勝負或滿盤和局的棋局不可作為續局資料
  if (gameState.status !== 'playing') {
    return null;
  }

  return {
    version: STORAGE_SCHEMA_VERSION,
    gameId: raw.gameId,
    difficulty: raw.difficulty,
    boardSize: expectedBoardSize,
    ruleMode: raw.ruleMode,
    sideChoice: raw.sideChoice,
    humanColor: raw.humanColor,
    moves: replayedMoves,
    statsRecorded: raw.statsRecorded,
    updatedAt: raw.updatedAt,
  };
}

function validateStats(raw: unknown): StatsSnapshot {
  const empty = createEmptyStats();
  if (!isPlainRecord(raw) || raw.version !== STORAGE_SCHEMA_VERSION) {
    return empty;
  }
  if (!isPlainRecord(raw.byDifficulty)) {
    return empty;
  }

  const readBucket = (difficulty: Difficulty): DifficultyStats => {
    const bucket = (raw.byDifficulty as Record<string, unknown>)[difficulty];
    if (!isPlainRecord(bucket)) {
      return createEmptyDifficultyStats();
    }
    return {
      wins: sanitizeNonNegInt(bucket.wins),
      losses: sanitizeNonNegInt(bucket.losses),
      draws: sanitizeNonNegInt(bucket.draws),
    };
  };

  return {
    version: STORAGE_SCHEMA_VERSION,
    byDifficulty: {
      beginner: readBucket('beginner'),
      easy: readBucket('easy'),
      advanced: readBucket('advanced'),
      master: readBucket('master'),
    },
  };
}

function validatePrefs(raw: unknown): PrefsSnapshot {
  const defaults = createDefaultPrefs();
  if (!isPlainRecord(raw) || raw.version !== STORAGE_SCHEMA_VERSION) {
    return defaults;
  }
  return {
    version: STORAGE_SCHEMA_VERSION,
    muted: typeof raw.muted === 'boolean' ? raw.muted : defaults.muted,
    showMoveNumbers:
      typeof raw.showMoveNumbers === 'boolean'
        ? raw.showMoveNumbers
        : defaults.showMoveNumbers,
    lastDifficulty: isDifficulty(raw.lastDifficulty)
      ? raw.lastDifficulty
      : defaults.lastDifficulty,
    lastSideChoice: isSideChoice(raw.lastSideChoice)
      ? raw.lastSideChoice
      : defaults.lastSideChoice,
    lastRuleMode: isRuleMode(raw.lastRuleMode)
      ? raw.lastRuleMode
      : defaults.lastRuleMode,
  };
}

/**
 * 建立附帶 `try/catch` 與記憶體 Map 降級保護的本機儲存介面。
 * 傳入 `backingStore` 可供單元測試注入故障或模擬儲存空間。
 */
export function createGameStorage(backingStore?: KeyValueStore | null): GameStorage {
  const memoryFallback = new Map<string, string>();
  // 寫入失敗過的鍵優先從記憶體讀取，避免讀到 localStorage 內的舊資料
  const fallbackKeys = new Set<string>();

  const getStore = (): KeyValueStore | null => {
    if (backingStore !== undefined) {
      return backingStore;
    }
    return resolveBrowserLocalStorage();
  };

  const readItem = (key: string): string | null => {
    if (fallbackKeys.has(key)) {
      return memoryFallback.get(key) ?? null;
    }
    const store = getStore();
    if (!store) {
      return memoryFallback.get(key) ?? null;
    }
    try {
      return store.getItem(key);
    } catch {
      return memoryFallback.get(key) ?? null;
    }
  };

  const writeItem = (key: string, value: string): void => {
    const store = getStore();
    if (!store) {
      memoryFallback.set(key, value);
      fallbackKeys.add(key);
      return;
    }
    try {
      store.setItem(key, value);
      fallbackKeys.delete(key);
      memoryFallback.delete(key);
    } catch {
      memoryFallback.set(key, value);
      fallbackKeys.add(key);
    }
  };

  const removeItem = (key: string): void => {
    const store = getStore();
    if (!store) {
      memoryFallback.delete(key);
      fallbackKeys.add(key);
      return;
    }
    try {
      store.removeItem(key);
      fallbackKeys.delete(key);
      memoryFallback.delete(key);
    } catch {
      memoryFallback.delete(key);
      fallbackKeys.add(key);
    }
  };

  return {
    loadActiveGame(): ActiveGameSnapshot | null {
      const serialized = readItem(STORAGE_KEY_ACTIVE_GAME);
      if (serialized === null) return null;
      let parsed: unknown;
      try {
        parsed = JSON.parse(serialized);
      } catch {
        removeItem(STORAGE_KEY_ACTIVE_GAME);
        return null;
      }
      const validated = validateAndReplayActiveGame(parsed);
      if (!validated) {
        removeItem(STORAGE_KEY_ACTIVE_GAME);
        return null;
      }
      return validated;
    },

    saveActiveGame(snapshot: ActiveGameSnapshot | null): void {
      if (snapshot === null) {
        removeItem(STORAGE_KEY_ACTIVE_GAME);
        return;
      }
      try {
        writeItem(STORAGE_KEY_ACTIVE_GAME, JSON.stringify(snapshot));
      } catch {
        // 序列化異常時靜默忽略，不中斷對局
      }
    },

    loadStats(): StatsSnapshot {
      const serialized = readItem(STORAGE_KEY_STATS);
      if (serialized === null) return createEmptyStats();
      try {
        return validateStats(JSON.parse(serialized));
      } catch {
        return createEmptyStats();
      }
    },

    saveStats(stats: StatsSnapshot): void {
      try {
        writeItem(STORAGE_KEY_STATS, JSON.stringify(stats));
      } catch {
        // 靜默降級
      }
    },

    loadPrefs(): PrefsSnapshot {
      const serialized = readItem(STORAGE_KEY_PREFS);
      if (serialized === null) return createDefaultPrefs();
      try {
        return validatePrefs(JSON.parse(serialized));
      } catch {
        return createDefaultPrefs();
      }
    },

    savePrefs(prefs: PrefsSnapshot): void {
      try {
        writeItem(STORAGE_KEY_PREFS, JSON.stringify(prefs));
      } catch {
        // 靜默降級
      }
    },
  };
}

export const defaultStorage: GameStorage = createGameStorage();

export function loadActiveGame(): ActiveGameSnapshot | null {
  return defaultStorage.loadActiveGame();
}

export function saveActiveGame(snapshot: ActiveGameSnapshot | null): void {
  defaultStorage.saveActiveGame(snapshot);
}

export function loadStats(): StatsSnapshot {
  return defaultStorage.loadStats();
}

export function saveStats(stats: StatsSnapshot): void {
  defaultStorage.saveStats(stats);
}

export function loadPrefs(): PrefsSnapshot {
  return defaultStorage.loadPrefs();
}

export function savePrefs(prefs: PrefsSnapshot): void {
  defaultStorage.savePrefs(prefs);
}
