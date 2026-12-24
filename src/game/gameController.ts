import {
  boardFromMoves,
  checkWinAt,
  createBoard,
  getRunSpan,
  oppositeColor,
  validateMove,
} from '../engine/rules';
import {
  COLOR_TO_CELL,
  DIFFICULTY_BOARD_SIZE,
  DIFFICULTY_LABELS,
} from '../engine/types';
import type {
  BoardSize,
  Color,
  Coord,
  Difficulty,
  FiveLine,
  ForbiddenReason,
  Move,
  PlayerSideChoice,
  RuleMode,
} from '../engine/types';
import { aiEngineClient } from './aiEngineClient';
import type { AiEngineClient } from './aiEngineClient';
import {
  AI_ERROR_TOAST,
  FORBIDDEN_TOAST_DETAIL,
  FORBIDDEN_TOAST_MS,
  FORBIDDEN_TOAST_TITLES,
  HINT_TIME_BUDGET_MS,
  INFO_TOAST_MS,
  NO_LEGAL_HINT_TOAST,
  RESTART_CONFIRM_MIN_MOVES,
} from './constants';
import type {
  HintProvider,
  MoveRequestContext,
  PlayerPort,
  PlayerPortKind,
  PortMoveResult,
} from './playerPort';
import { AiWorkerPort } from './ports/AiWorkerPort';
import { HumanLocalPort } from './ports/HumanLocalPort';
import { soundManager } from './sound';
import type { SoundPort } from './sound';
import {
  STORAGE_SCHEMA_VERSION,
  createEmptyStats,
  defaultStorage,
} from './storage';
import type {
  ActiveGameSnapshot,
  GameStorage,
  PrefsSnapshot,
  StatsSnapshot,
} from './storage';

export type GamePhase =
  | 'menu'
  | 'playing'
  | 'ai-thinking'
  | 'ended-panel'
  | 'ended-viewing';

export type EndReason = 'five' | 'overline-white' | 'draw' | 'no-legal-move';

export type ConfirmDialogKind = 'restart' | 'clear-stats';

export interface ForbiddenToastState {
  readonly id: number;
  readonly reason: ForbiddenReason;
  readonly title: string;
  readonly detail: string;
}

export interface InfoToastState {
  readonly id: number;
  readonly text: string;
}

export type MoveOutcome =
  | { readonly accepted: true; readonly move: Move }
  | {
      readonly accepted: false;
      readonly reason: 'not-playing' | 'out-of-bounds' | 'occupied' | 'forbidden';
      readonly forbiddenReason?: ForbiddenReason;
    };

export interface GameSnapshot {
  readonly phase: GamePhase;
  readonly gameId: string | null;
  readonly difficulty: Difficulty;
  readonly boardSize: BoardSize;
  readonly ruleMode: RuleMode;
  readonly sideChoice: PlayerSideChoice;
  readonly humanColor: Color;
  readonly moves: readonly Move[];
  readonly boardCells: Uint8Array;
  readonly nextColor: Color;
  readonly winner: Color | null;
  readonly endReason: EndReason | null;
  readonly winLine: FiveLine | null;
  readonly hintMove: Coord | null;
  readonly hintLoading: boolean;
  readonly forbiddenToast: ForbiddenToastState | null;
  readonly infoToast: InfoToastState | null;
  readonly canUndo: boolean;
  readonly statsRecorded: boolean;
  readonly confirmDialog: ConfirmDialogKind | null;
  readonly savedGame: ActiveGameSnapshot | null;
  readonly stats: StatsSnapshot;
  readonly prefs: PrefsSnapshot;
}

export type AiClientPort = HintProvider &
  Pick<
    AiEngineClient,
    'allocateRequestId' | 'requestMove' | 'cancelAll' | 'cancelMove'
  >;

export interface PortPair {
  readonly black: PlayerPort;
  readonly white: PlayerPort;
}

export interface PortFactoryParams {
  readonly difficulty: Difficulty;
  readonly humanColor: Color;
  readonly aiColor: Color;
  readonly aiClient: AiClientPort;
}

export interface GameControllerOptions {
  readonly storage?: GameStorage;
  readonly sound?: SoundPort;
  readonly aiClient?: AiClientPort;
  readonly createPorts?: (params: PortFactoryParams) => PortPair;
  readonly random?: () => number;
  readonly forbiddenToastMs?: number;
  readonly infoToastMs?: number;
}

function defaultCreatePorts(params: PortFactoryParams): PortPair {
  const humanPort = new HumanLocalPort(`human-${params.humanColor}`, '玩家');
  const aiPort = new AiWorkerPort({
    id: `ai-${params.aiColor}`,
    label: `電腦（${DIFFICULTY_LABELS[params.difficulty]}）`,
    client: params.aiClient,
  });
  return params.humanColor === 'black'
    ? { black: humanPort, white: aiPort }
    : { black: aiPort, white: humanPort };
}

function isSubmittableHumanPort(
  port: PlayerPort,
): port is PlayerPort & { submitMove(coord: Coord): boolean } {
  return (
    'submitMove' in port &&
    typeof (port as { submitMove?: unknown }).submitMove === 'function'
  );
}

/**
 * 依目前階段、玩家執色與歷史手數計算精確退手數（對齊驗收規格 F2、F3、F8）。
 */
export function computeUndoPopCount(
  phase: GamePhase,
  humanColor: Color,
  moves: readonly Move[],
): number {
  const len = moves.length;
  if (phase === 'menu' || len === 0) {
    return 0;
  }

  if (phase === 'playing') {
    if (humanColor === 'black') {
      return len >= 2 ? 2 : 1;
    }
    // 執白且盤面僅 AI 第一手時禁用悔棋（F2）
    if (len <= 1) {
      return 0;
    }
    return len >= 3 ? 2 : 1;
  }

  if (phase === 'ai-thinking') {
    if (humanColor === 'black') {
      return 1;
    }
    // 執白且僅 AI 開局第一手時不可悔棋
    return len >= 2 ? 1 : 0;
  }

  // ended-panel / ended-viewing：悔一步再試永遠退回玩家回合
  const lastMove = moves[len - 1];
  if (lastMove.color === humanColor) {
    return 1;
  }
  return len >= 2 ? 2 : 1;
}

/**
 * 純 TypeScript 對局狀態機與外部 Store（零 React 相依，可於 Node 環境獨立測試）。
 */
export class GameController {
  private readonly storage: GameStorage;
  private readonly sound: SoundPort;
  private readonly aiClient: AiClientPort;
  private readonly createPortsFn: (params: PortFactoryParams) => PortPair;
  private readonly randomFn: () => number;
  private readonly forbiddenToastMs: number;
  private readonly infoToastMs: number;

  private readonly listeners = new Set<() => void>();
  private ports: PortPair | null = null;
  private snapshot: GameSnapshot;

  private gameEpoch = 0;
  private activeHumanRequestId: number | null = null;
  private activeAiRequestId: number | null = null;
  private activeTurnAbort: AbortController | null = null;
  private activeHintRequestId: number | null = null;
  private activeHintAbort: AbortController | null = null;

  private nextToastId = 1;
  private nextFallbackGameSeq = 1;
  private forbiddenToastTimer: ReturnType<typeof setTimeout> | null = null;
  private infoToastTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: GameControllerOptions = {}) {
    this.storage = options.storage ?? defaultStorage;
    this.sound = options.sound ?? soundManager;
    this.aiClient = options.aiClient ?? aiEngineClient;
    this.createPortsFn = options.createPorts ?? defaultCreatePorts;
    this.randomFn = options.random ?? Math.random;
    this.forbiddenToastMs = options.forbiddenToastMs ?? FORBIDDEN_TOAST_MS;
    this.infoToastMs = options.infoToastMs ?? INFO_TOAST_MS;

    const prefs = this.storage.loadPrefs();
    const stats = this.storage.loadStats();
    const savedGame = this.storage.loadActiveGame();
    this.sound.setMuted(prefs.muted);

    const boardSize = DIFFICULTY_BOARD_SIZE[prefs.lastDifficulty];
    this.snapshot = {
      phase: 'menu',
      gameId: null,
      difficulty: prefs.lastDifficulty,
      boardSize,
      ruleMode: prefs.lastRuleMode,
      sideChoice: prefs.lastSideChoice,
      humanColor: prefs.lastSideChoice === 'white' ? 'white' : 'black',
      moves: [],
      boardCells: createBoard(boardSize).cells,
      nextColor: 'black',
      winner: null,
      endReason: null,
      winLine: null,
      hintMove: null,
      hintLoading: false,
      forbiddenToast: null,
      infoToast: null,
      canUndo: false,
      statsRecorded: false,
      confirmDialog: null,
      savedGame,
      stats,
      prefs,
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): GameSnapshot => {
    return this.snapshot;
  };

  selectMenuDifficulty(difficulty: Difficulty): void {
    const prefs: PrefsSnapshot = {
      ...this.snapshot.prefs,
      lastDifficulty: difficulty,
    };
    this.storage.savePrefs(prefs);
    if (this.snapshot.phase !== 'menu') {
      this.setSnapshot({ ...this.snapshot, prefs });
      return;
    }
    const boardSize = DIFFICULTY_BOARD_SIZE[difficulty];
    this.setSnapshot({
      ...this.snapshot,
      difficulty,
      boardSize,
      boardCells: createBoard(boardSize).cells,
      prefs,
    });
  }

  selectMenuSide(sideChoice: PlayerSideChoice): void {
    const prefs: PrefsSnapshot = {
      ...this.snapshot.prefs,
      lastSideChoice: sideChoice,
    };
    this.storage.savePrefs(prefs);
    if (this.snapshot.phase !== 'menu') {
      this.setSnapshot({ ...this.snapshot, prefs });
      return;
    }
    this.setSnapshot({
      ...this.snapshot,
      sideChoice,
      humanColor: sideChoice === 'white' ? 'white' : 'black',
      prefs,
    });
  }

  selectMenuRule(ruleMode: RuleMode): void {
    const prefs: PrefsSnapshot = {
      ...this.snapshot.prefs,
      lastRuleMode: ruleMode,
    };
    this.storage.savePrefs(prefs);
    if (this.snapshot.phase !== 'menu') {
      this.setSnapshot({ ...this.snapshot, prefs });
      return;
    }
    this.setSnapshot({
      ...this.snapshot,
      ruleMode,
      prefs,
    });
  }

  startNewGame(): void {
    const { difficulty, sideChoice, ruleMode, prefs } = this.snapshot;
    const nextPrefs: PrefsSnapshot = {
      ...prefs,
      lastDifficulty: difficulty,
      lastSideChoice: sideChoice,
      lastRuleMode: ruleMode,
    };
    this.storage.savePrefs(nextPrefs);
    this.launchFreshGame(difficulty, sideChoice, ruleMode, nextPrefs);
  }

  playAgain(): void {
    const { difficulty, sideChoice, ruleMode, prefs } = this.snapshot;
    this.launchFreshGame(difficulty, sideChoice, ruleMode, prefs);
  }

  resumeSavedGame(): boolean {
    const saved = this.storage.loadActiveGame();
    if (!saved) {
      this.setSnapshot({ ...this.snapshot, savedGame: null });
      return false;
    }

    this.cancelInFlightWork();
    this.clearToastsInternal();
    this.gameEpoch += 1;

    const boardCells = boardFromMoves(saved.boardSize, saved.moves).cells;
    const nextColor: Color = saved.moves.length % 2 === 0 ? 'black' : 'white';
    this.resetPorts(saved.difficulty, saved.humanColor);

    const activePort = this.ports?.[nextColor];
    const phase: GamePhase =
      activePort && activePort.kind === 'human-local'
        ? 'playing'
        : 'ai-thinking';

    this.setSnapshot({
      ...this.snapshot,
      phase,
      gameId: saved.gameId,
      difficulty: saved.difficulty,
      boardSize: saved.boardSize,
      ruleMode: saved.ruleMode,
      sideChoice: saved.sideChoice,
      humanColor: saved.humanColor,
      moves: saved.moves,
      boardCells,
      nextColor,
      winner: null,
      endReason: null,
      winLine: null,
      hintMove: null,
      hintLoading: false,
      forbiddenToast: null,
      infoToast: null,
      canUndo:
        computeUndoPopCount(phase, saved.humanColor, saved.moves) > 0,
      statsRecorded: saved.statsRecorded,
      confirmDialog: null,
      savedGame: saved,
    });

    this.beginTurn();
    return true;
  }

  attemptHumanMove(coord: Coord): MoveOutcome {
    const s = this.snapshot;
    if (s.phase !== 'playing' || s.nextColor !== s.humanColor) {
      return { accepted: false, reason: 'not-playing' };
    }

    const validation = validateMove(
      { size: s.boardSize, cells: s.boardCells },
      coord.row,
      coord.col,
      s.humanColor,
      s.ruleMode,
    );

    if (!validation.valid) {
      if (validation.code === 'forbidden' && validation.forbiddenReason) {
        this.showForbiddenToast(validation.forbiddenReason);
        this.sound.playForbidden();
        return {
          accepted: false,
          reason: 'forbidden',
          forbiddenReason: validation.forbiddenReason,
        };
      }
      return {
        accepted: false,
        reason: validation.code === 'occupied' ? 'occupied' : 'out-of-bounds',
      };
    }

    // 僅在合法後才提交並消耗 HumanLocalPort 待決 Promise，同步推進狀態機
    const port = this.ports?.[s.humanColor];
    this.activeHumanRequestId = null;
    this.clearTurnAbortOnly();
    if (port && isSubmittableHumanPort(port)) {
      port.submitMove(coord);
    }

    const move: Move = {
      row: coord.row,
      col: coord.col,
      color: s.humanColor,
    };
    this.commitMove(move, s.humanColor);
    return { accepted: true, move };
  }

  undo(): void {
    const s = this.snapshot;
    if (s.phase !== 'playing' && s.phase !== 'ai-thinking') {
      return;
    }
    const popCount = computeUndoPopCount(s.phase, s.humanColor, s.moves);
    if (popCount === 0) return;

    this.cancelInFlightWork();
    this.clearToastsInternal();
    this.gameEpoch += 1;

    const nextMoves = s.moves.slice(0, s.moves.length - popCount);
    this.applyRewindState(nextMoves, s.statsRecorded);
  }

  retryUndo(): void {
    const s = this.snapshot;
    if (s.phase !== 'ended-panel' && s.phase !== 'ended-viewing') {
      return;
    }
    const popCount = computeUndoPopCount(s.phase, s.humanColor, s.moves);
    if (popCount === 0) return;

    this.cancelInFlightWork();
    this.clearToastsInternal();
    this.gameEpoch += 1;

    const nextMoves = s.moves.slice(0, s.moves.length - popCount);
    // 保留原 gameId 與 statsRecorded=true，重整後再結束仍不重複累計戰績（F8/G2）
    this.applyRewindState(nextMoves, true);
  }

  requestHint(): void {
    const s = this.snapshot;
    if (
      s.phase !== 'playing' ||
      s.hintLoading ||
      s.nextColor !== s.humanColor
    ) {
      return;
    }

    this.cancelHintInternal();
    this.dismissInfoToast();

    const requestId = this.aiClient.allocateRequestId();
    const gameEpoch = this.gameEpoch;
    const movesLen = s.moves.length;
    const abortController = new AbortController();

    this.activeHintRequestId = requestId;
    this.activeHintAbort = abortController;

    this.setSnapshot({
      ...this.snapshot,
      hintMove: null,
      hintLoading: true,
    });

    const ctx: MoveRequestContext = {
      requestId,
      gameEpoch,
      boardSize: s.boardSize,
      cells: s.boardCells.slice(),
      color: s.humanColor,
      ruleMode: s.ruleMode,
      difficulty: s.difficulty,
      moves: s.moves,
      timeBudgetMs: HINT_TIME_BUDGET_MS,
      signal: abortController.signal,
    };

    this.aiClient
      .requestHint(ctx)
      .then((coord) => {
        if (
          this.snapshot.phase !== 'playing' ||
          requestId !== this.activeHintRequestId ||
          gameEpoch !== this.gameEpoch ||
          movesLen !== this.snapshot.moves.length
        ) {
          return;
        }
        this.activeHintRequestId = null;
        this.activeHintAbort = null;
        if (coord === null) {
          this.setSnapshot({
            ...this.snapshot,
            hintMove: null,
            hintLoading: false,
          });
          this.showInfoToast(NO_LEGAL_HINT_TOAST);
          return;
        }
        this.setSnapshot({
          ...this.snapshot,
          hintMove: { row: coord.row, col: coord.col },
          hintLoading: false,
        });
      })
      .catch(() => {
        if (
          requestId !== this.activeHintRequestId ||
          gameEpoch !== this.gameEpoch
        ) {
          return;
        }
        this.activeHintRequestId = null;
        this.activeHintAbort = null;
        this.setSnapshot({
          ...this.snapshot,
          hintMove: null,
          hintLoading: false,
        });
      });
  }

  requestRestart(): void {
    const s = this.snapshot;
    if (s.phase !== 'playing' && s.phase !== 'ai-thinking') {
      return;
    }
    if (s.moves.length >= RESTART_CONFIRM_MIN_MOVES) {
      this.setSnapshot({ ...s, confirmDialog: 'restart' });
      return;
    }
    this.playAgain();
  }

  requestClearStats(): void {
    this.setSnapshot({ ...this.snapshot, confirmDialog: 'clear-stats' });
  }

  confirmAction(): void {
    const kind = this.snapshot.confirmDialog;
    if (kind === null) return;
    if (kind === 'restart') {
      this.setSnapshot({ ...this.snapshot, confirmDialog: null });
      this.playAgain();
      return;
    }
    const emptyStats = createEmptyStats();
    this.storage.saveStats(emptyStats);
    this.setSnapshot({
      ...this.snapshot,
      stats: emptyStats,
      confirmDialog: null,
    });
  }

  cancelDialog(): void {
    if (this.snapshot.confirmDialog === null) return;
    this.setSnapshot({ ...this.snapshot, confirmDialog: null });
  }

  viewBoard(): void {
    if (this.snapshot.phase !== 'ended-panel') return;
    this.setSnapshot({ ...this.snapshot, phase: 'ended-viewing' });
  }

  showResultPanel(): void {
    if (this.snapshot.phase !== 'ended-viewing') return;
    this.setSnapshot({ ...this.snapshot, phase: 'ended-panel' });
  }

  returnToMenu(): void {
    this.cancelInFlightWork();
    this.clearToastsInternal();
    this.gameEpoch += 1;
    this.disposePorts();

    const savedGame = this.storage.loadActiveGame();
    const { prefs } = this.snapshot;
    const difficulty = prefs.lastDifficulty;
    const boardSize = DIFFICULTY_BOARD_SIZE[difficulty];

    this.setSnapshot({
      ...this.snapshot,
      phase: 'menu',
      gameId: null,
      difficulty,
      boardSize,
      ruleMode: prefs.lastRuleMode,
      sideChoice: prefs.lastSideChoice,
      humanColor: prefs.lastSideChoice === 'white' ? 'white' : 'black',
      moves: [],
      boardCells: createBoard(boardSize).cells,
      nextColor: 'black',
      winner: null,
      endReason: null,
      winLine: null,
      hintMove: null,
      hintLoading: false,
      forbiddenToast: null,
      infoToast: null,
      canUndo: false,
      statsRecorded: false,
      confirmDialog: null,
      savedGame,
    });
  }

  toggleMute(): void {
    const nextMuted = !this.snapshot.prefs.muted;
    const nextPrefs: PrefsSnapshot = {
      ...this.snapshot.prefs,
      muted: nextMuted,
    };
    this.sound.setMuted(nextMuted);
    this.storage.savePrefs(nextPrefs);
    this.setSnapshot({ ...this.snapshot, prefs: nextPrefs });
  }

  toggleMoveNumbers(): void {
    const nextShow = !this.snapshot.prefs.showMoveNumbers;
    const nextPrefs: PrefsSnapshot = {
      ...this.snapshot.prefs,
      showMoveNumbers: nextShow,
    };
    this.storage.savePrefs(nextPrefs);
    this.setSnapshot({ ...this.snapshot, prefs: nextPrefs });
  }

  dismissForbiddenToast(): void {
    if (this.forbiddenToastTimer !== null) {
      clearTimeout(this.forbiddenToastTimer);
      this.forbiddenToastTimer = null;
    }
    if (this.snapshot.forbiddenToast === null) return;
    this.setSnapshot({ ...this.snapshot, forbiddenToast: null });
  }

  dismissInfoToast(): void {
    if (this.infoToastTimer !== null) {
      clearTimeout(this.infoToastTimer);
      this.infoToastTimer = null;
    }
    if (this.snapshot.infoToast === null) return;
    this.setSnapshot({ ...this.snapshot, infoToast: null });
  }

  dispose(): void {
    this.gameEpoch += 1;
    this.cancelInFlightWork();
    this.clearToastsInternal();
    this.disposePorts();
    this.aiClient.cancelAll();
    this.listeners.clear();
  }

  private launchFreshGame(
    difficulty: Difficulty,
    sideChoice: PlayerSideChoice,
    ruleMode: RuleMode,
    prefs: PrefsSnapshot,
  ): void {
    this.cancelInFlightWork();
    this.clearToastsInternal();
    this.gameEpoch += 1;

    const boardSize = DIFFICULTY_BOARD_SIZE[difficulty];
    const humanColor: Color =
      sideChoice === 'random'
        ? this.randomFn() < 0.5
          ? 'black'
          : 'white'
        : sideChoice;

    this.resetPorts(difficulty, humanColor);
    this.storage.saveActiveGame(null);

    const activePort = this.ports?.black;
    const phase: GamePhase =
      activePort && activePort.kind === 'human-local'
        ? 'playing'
        : 'ai-thinking';

    this.setSnapshot({
      ...this.snapshot,
      phase,
      gameId: this.createGameId(),
      difficulty,
      boardSize,
      ruleMode,
      sideChoice,
      humanColor,
      moves: [],
      boardCells: createBoard(boardSize).cells,
      nextColor: 'black',
      winner: null,
      endReason: null,
      winLine: null,
      hintMove: null,
      hintLoading: false,
      forbiddenToast: null,
      infoToast: null,
      canUndo: computeUndoPopCount(phase, humanColor, []) > 0,
      statsRecorded: false,
      confirmDialog: null,
      savedGame: null,
      prefs,
    });

    this.beginTurn();
  }

  private applyRewindState(
    nextMoves: readonly Move[],
    keepStatsRecorded: boolean,
  ): void {
    const s = this.snapshot;
    const boardCells = boardFromMoves(s.boardSize, nextMoves).cells;
    const nextColor: Color = nextMoves.length % 2 === 0 ? 'black' : 'white';
    const activePort = this.ports?.[nextColor];
    const phase: GamePhase =
      activePort && activePort.kind === 'human-local'
        ? 'playing'
        : 'ai-thinking';

    let savedGame: ActiveGameSnapshot | null = null;
    if (nextMoves.length >= 1 && s.gameId !== null) {
      savedGame = {
        version: STORAGE_SCHEMA_VERSION,
        gameId: s.gameId,
        difficulty: s.difficulty,
        boardSize: s.boardSize,
        ruleMode: s.ruleMode,
        sideChoice: s.sideChoice,
        humanColor: s.humanColor,
        moves: nextMoves,
        statsRecorded: keepStatsRecorded,
        updatedAt: Date.now(),
      };
      this.storage.saveActiveGame(savedGame);
    } else {
      this.storage.saveActiveGame(null);
    }

    this.setSnapshot({
      ...s,
      phase,
      moves: nextMoves,
      boardCells,
      nextColor,
      winner: null,
      endReason: null,
      winLine: null,
      hintMove: null,
      hintLoading: false,
      forbiddenToast: null,
      infoToast: null,
      canUndo: computeUndoPopCount(phase, s.humanColor, nextMoves) > 0,
      statsRecorded: keepStatsRecorded,
      confirmDialog: null,
      savedGame,
    });

    this.beginTurn();
  }

  private beginTurn(): void {
    if (!this.ports) return;
    const s = this.snapshot;
    if (s.phase !== 'playing' && s.phase !== 'ai-thinking') return;

    const expectedColor = s.nextColor;
    const port = this.ports[expectedColor];
    const requestId = this.aiClient.allocateRequestId();
    const gameEpoch = this.gameEpoch;
    const abortController = new AbortController();

    this.activeTurnAbort = abortController;
    if (port.kind === 'human-local') {
      this.activeHumanRequestId = requestId;
      this.activeAiRequestId = null;
    } else {
      this.activeAiRequestId = requestId;
      this.activeHumanRequestId = null;
    }

    const ctx: MoveRequestContext = {
      requestId,
      gameEpoch,
      boardSize: s.boardSize,
      cells: s.boardCells.slice(),
      color: expectedColor,
      ruleMode: s.ruleMode,
      difficulty: s.difficulty,
      moves: s.moves,
      signal: abortController.signal,
    };

    port
      .requestMove(ctx)
      .then((result) => {
        this.handlePortMoveResult(
          requestId,
          gameEpoch,
          expectedColor,
          port.kind,
          result,
        );
      })
      .catch(() => {
        if (
          gameEpoch !== this.gameEpoch ||
          (port.kind === 'human-local'
            ? requestId !== this.activeHumanRequestId
            : requestId !== this.activeAiRequestId)
        ) {
          return;
        }
        this.activeHumanRequestId = null;
        this.activeAiRequestId = null;
        this.clearTurnAbortOnly();
        if (port.kind !== 'human-local') {
          this.recoverFromAiFailure();
        }
      });
  }

  private handlePortMoveResult(
    requestId: number,
    gameEpoch: number,
    expectedColor: Color,
    portKind: PlayerPortKind,
    result: PortMoveResult | null,
  ): void {
    // 三重防過期守門：phase + requestId + gameEpoch（外加預期執色）
    const isHumanPort = portKind === 'human-local';
    if (
      gameEpoch !== this.gameEpoch ||
      expectedColor !== this.snapshot.nextColor ||
      (isHumanPort
        ? this.snapshot.phase !== 'playing' ||
          requestId !== this.activeHumanRequestId
        : this.snapshot.phase !== 'ai-thinking' ||
          requestId !== this.activeAiRequestId)
    ) {
      return;
    }

    if (isHumanPort) {
      this.activeHumanRequestId = null;
    } else {
      this.activeAiRequestId = null;
    }
    this.clearTurnAbortOnly();

    if (!result) {
      if (!isHumanPort) {
        this.recoverFromAiFailure();
      }
      return;
    }

    if (result.noLegalMoves || result.move === null) {
      this.finalizeGame(
        null,
        'no-legal-move',
        null,
        this.snapshot.moves,
        this.snapshot.boardCells,
      );
      return;
    }

    this.commitMove(
      { row: result.move.row, col: result.move.col, color: expectedColor },
      expectedColor,
    );
  }

  private commitMove(move: Move, color: Color): void {
    const s = this.snapshot;
    const validation = validateMove(
      { size: s.boardSize, cells: s.boardCells },
      move.row,
      move.col,
      color,
      s.ruleMode,
    );
    if (!validation.valid) {
      if (color !== s.humanColor || s.phase === 'ai-thinking') {
        this.recoverFromAiFailure();
      }
      return;
    }

    this.cancelHintInternal();
    this.clearToastsInternal();

    const nextCells = s.boardCells.slice();
    nextCells[move.row * s.boardSize + move.col] = COLOR_TO_CELL[color];
    const nextMoves: readonly Move[] = [...s.moves, move];

    this.sound.playStonePlace(color);

    const winResult = checkWinAt(
      { size: s.boardSize, cells: nextCells },
      move.row,
      move.col,
      color,
      s.ruleMode,
    );
    if (winResult) {
      const dr = winResult.winLine[1].row - winResult.winLine[0].row;
      const dc = winResult.winLine[1].col - winResult.winLine[0].col;
      const span = getRunSpan(
        { size: s.boardSize, cells: nextCells },
        move.row,
        move.col,
        dr,
        dc,
        COLOR_TO_CELL[color],
      );
      const endReason: EndReason =
        s.ruleMode === 'renju' && color === 'white' && span.length >= 6
          ? 'overline-white'
          : 'five';
      this.finalizeGame(
        winResult.winner,
        endReason,
        winResult.winLine,
        nextMoves,
        nextCells,
      );
      return;
    }

    if (nextMoves.length >= s.boardSize * s.boardSize) {
      this.finalizeGame(null, 'draw', null, nextMoves, nextCells);
      return;
    }

    const nextColor = oppositeColor(color);
    const activePort = this.ports?.[nextColor];
    const nextPhase: GamePhase =
      activePort && activePort.kind === 'human-local'
        ? 'playing'
        : 'ai-thinking';

    const savedGame: ActiveGameSnapshot | null =
      s.gameId !== null
        ? {
            version: STORAGE_SCHEMA_VERSION,
            gameId: s.gameId,
            difficulty: s.difficulty,
            boardSize: s.boardSize,
            ruleMode: s.ruleMode,
            sideChoice: s.sideChoice,
            humanColor: s.humanColor,
            moves: nextMoves,
            statsRecorded: s.statsRecorded,
            updatedAt: Date.now(),
          }
        : null;
    if (savedGame) {
      this.storage.saveActiveGame(savedGame);
    }

    this.setSnapshot({
      ...s,
      phase: nextPhase,
      moves: nextMoves,
      boardCells: nextCells,
      nextColor,
      hintMove: null,
      hintLoading: false,
      forbiddenToast: null,
      infoToast: null,
      canUndo: computeUndoPopCount(nextPhase, s.humanColor, nextMoves) > 0,
      savedGame,
    });

    this.beginTurn();
  }

  private finalizeGame(
    winner: Color | null,
    endReason: EndReason,
    winLine: FiveLine | null,
    moves: readonly Move[],
    boardCells: Uint8Array,
  ): void {
    this.cancelInFlightWork();

    const s = this.snapshot;
    let nextStats = s.stats;
    if (!s.statsRecorded) {
      const current = s.stats.byDifficulty[s.difficulty];
      const updatedBucket =
        winner === null
          ? { ...current, draws: current.draws + 1 }
          : winner === s.humanColor
            ? { ...current, wins: current.wins + 1 }
            : { ...current, losses: current.losses + 1 };
      nextStats = {
        version: STORAGE_SCHEMA_VERSION,
        byDifficulty: {
          ...s.stats.byDifficulty,
          [s.difficulty]: updatedBucket,
        },
      };
      this.storage.saveStats(nextStats);
    }

    // 對局結束後清除續局存檔，確保重整不再顯示「繼續上次對局」（G2）
    this.storage.saveActiveGame(null);

    if (winner === null) {
      this.sound.playDraw();
    } else if (winner === s.humanColor) {
      this.sound.playWin();
    } else {
      this.sound.playLose();
    }

    this.setSnapshot({
      ...s,
      phase: 'ended-panel',
      moves,
      boardCells,
      winner,
      endReason,
      winLine,
      hintMove: null,
      hintLoading: false,
      forbiddenToast: null,
      canUndo: computeUndoPopCount('ended-panel', s.humanColor, moves) > 0,
      statsRecorded: true,
      confirmDialog: null,
      savedGame: null,
      stats: nextStats,
    });
  }

  private recoverFromAiFailure(): void {
    const s = this.snapshot;
    if (s.phase !== 'ai-thinking') {
      return;
    }

    if (s.moves.length === 0) {
      // 白棋開局前尚無玩家落子，安全返回主選單並提示異常，避免進入錯誤執色回合
      this.returnToMenu();
      this.showInfoToast(AI_ERROR_TOAST);
      return;
    }

    const lastMove = s.moves[s.moves.length - 1];
    if (lastMove.color !== s.humanColor) {
      this.returnToMenu();
      this.showInfoToast(AI_ERROR_TOAST);
      return;
    }

    this.cancelInFlightWork();
    this.clearToastsInternal();
    this.gameEpoch += 1;

    const revertedMoves = s.moves.slice(0, -1);
    const revertedBoard = boardFromMoves(s.boardSize, revertedMoves);
    const savedGame: ActiveGameSnapshot | null =
      revertedMoves.length > 0 && s.gameId !== null
        ? {
            version: STORAGE_SCHEMA_VERSION,
            gameId: s.gameId,
            difficulty: s.difficulty,
            boardSize: s.boardSize,
            ruleMode: s.ruleMode,
            sideChoice: s.sideChoice,
            humanColor: s.humanColor,
            moves: revertedMoves,
            statsRecorded: s.statsRecorded,
            updatedAt: Date.now(),
          }
        : null;
    this.storage.saveActiveGame(savedGame);

    this.setSnapshot({
      ...s,
      phase: 'playing',
      moves: revertedMoves,
      boardCells: revertedBoard.cells,
      nextColor: s.humanColor,
      hintMove: null,
      hintLoading: false,
      forbiddenToast: null,
      infoToast: null,
      canUndo: computeUndoPopCount('playing', s.humanColor, revertedMoves) > 0,
      confirmDialog: null,
      savedGame,
    });
    this.showInfoToast(AI_ERROR_TOAST);
    this.beginTurn();
  }

  private showForbiddenToast(reason: ForbiddenReason): void {
    if (this.forbiddenToastTimer !== null) {
      clearTimeout(this.forbiddenToastTimer);
      this.forbiddenToastTimer = null;
    }
    const id = this.nextToastId++;
    this.setSnapshot({
      ...this.snapshot,
      forbiddenToast: {
        id,
        reason,
        title: FORBIDDEN_TOAST_TITLES[reason],
        detail: FORBIDDEN_TOAST_DETAIL,
      },
    });
    this.forbiddenToastTimer = setTimeout(() => {
      this.forbiddenToastTimer = null;
      if (this.snapshot.forbiddenToast?.id === id) {
        this.setSnapshot({ ...this.snapshot, forbiddenToast: null });
      }
    }, this.forbiddenToastMs);
  }

  private showInfoToast(text: string): void {
    if (this.infoToastTimer !== null) {
      clearTimeout(this.infoToastTimer);
      this.infoToastTimer = null;
    }
    const id = this.nextToastId++;
    this.setSnapshot({
      ...this.snapshot,
      infoToast: { id, text },
    });
    this.infoToastTimer = setTimeout(() => {
      this.infoToastTimer = null;
      if (this.snapshot.infoToast?.id === id) {
        this.setSnapshot({ ...this.snapshot, infoToast: null });
      }
    }, this.infoToastMs);
  }

  private clearToastsInternal(): void {
    if (this.forbiddenToastTimer !== null) {
      clearTimeout(this.forbiddenToastTimer);
      this.forbiddenToastTimer = null;
    }
    if (this.infoToastTimer !== null) {
      clearTimeout(this.infoToastTimer);
      this.infoToastTimer = null;
    }
  }

  private cancelHintInternal(): void {
    const reqId = this.activeHintRequestId;
    const abort = this.activeHintAbort;
    this.activeHintRequestId = null;
    this.activeHintAbort = null;
    if (abort) {
      abort.abort();
    }
    if (reqId !== null) {
      this.aiClient.cancelHint(reqId);
    }
  }

  private clearTurnAbortOnly(): void {
    this.activeTurnAbort = null;
  }

  private cancelInFlightWork(): void {
    const humanReqId = this.activeHumanRequestId;
    const aiReqId = this.activeAiRequestId;
    const turnAbort = this.activeTurnAbort;

    this.activeHumanRequestId = null;
    this.activeAiRequestId = null;
    this.activeTurnAbort = null;

    if (turnAbort) {
      turnAbort.abort();
    }
    if (this.ports) {
      if (humanReqId !== null) {
        this.ports.black.cancel(humanReqId);
        this.ports.white.cancel(humanReqId);
      }
      if (aiReqId !== null) {
        this.ports.black.cancel(aiReqId);
        this.ports.white.cancel(aiReqId);
      }
    }
    if (aiReqId !== null) {
      this.aiClient.cancelMove(aiReqId);
    }
    this.cancelHintInternal();
  }

  private resetPorts(difficulty: Difficulty, humanColor: Color): void {
    this.disposePorts();
    const aiColor = oppositeColor(humanColor);
    this.ports = this.createPortsFn({
      difficulty,
      humanColor,
      aiColor,
      aiClient: this.aiClient,
    });
  }

  private disposePorts(): void {
    if (!this.ports) return;
    const current = this.ports;
    this.ports = null;
    current.black.dispose();
    current.white.dispose();
  }

  private createGameId(): string {
    try {
      const cryptoObj = (
        globalThis as unknown as { crypto?: { randomUUID?: () => string } }
      ).crypto;
      if (cryptoObj && typeof cryptoObj.randomUUID === 'function') {
        return cryptoObj.randomUUID();
      }
    } catch {
      // 忽略並改用備援序號
    }
    return `${Date.now().toString(36)}-${Math.floor(this.randomFn() * 0xffffffff).toString(36)}-${this.nextFallbackGameSeq++}`;
  }

  private setSnapshot(next: GameSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) {
      listener();
    }
  }
}
