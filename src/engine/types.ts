export type BoardSize = 11 | 15;
export type Color = 'black' | 'white';
export type PlayerSideChoice = 'black' | 'white' | 'random';
export type RuleMode = 'freestyle' | 'renju';
export type Difficulty = 'beginner' | 'easy' | 'advanced' | 'master';
export type GameStatus = 'playing' | 'black_win' | 'white_win' | 'draw';
export type ForbiddenReason = 'double-three' | 'double-four' | 'overline';

export const CELL_EMPTY = 0;
export const CELL_BLACK = 1;
export const CELL_WHITE = 2;
export type Cell = typeof CELL_EMPTY | typeof CELL_BLACK | typeof CELL_WHITE;
export type StoneCell = typeof CELL_BLACK | typeof CELL_WHITE;

export interface Coord {
  readonly row: number;
  readonly col: number;
}

export interface Move extends Coord {
  readonly color: Color;
}

/** 1D row-major board: index = row * size + col. (0, 0) is top-left corner. */
export interface Board {
  readonly size: BoardSize;
  readonly cells: Uint8Array;
}

export interface ForbiddenDetail {
  readonly liveThrees: number;
  readonly fours: number;
  readonly maxRun: number;
}

export type ForbiddenCheckResult =
  | { readonly forbidden: false }
  | {
      readonly forbidden: true;
      readonly reason: ForbiddenReason;
      readonly detail: ForbiddenDetail;
    };

export type FiveLine = readonly [Coord, Coord, Coord, Coord, Coord];

export interface WinResult {
  readonly winner: Color;
  readonly winLine: FiveLine;
}

export type InvalidMoveCode =
  | 'out-of-bounds'
  | 'occupied'
  | 'game-over'
  | 'wrong-turn'
  | 'forbidden';

export type MoveValidationResult =
  | { readonly valid: true }
  | {
      readonly valid: false;
      readonly code: InvalidMoveCode;
      readonly forbiddenReason?: ForbiddenReason;
    };

export interface GameState {
  readonly size: BoardSize;
  readonly cells: Uint8Array;
  readonly ruleMode: RuleMode;
  readonly nextColor: Color;
  readonly moves: readonly Move[];
  readonly status: GameStatus;
  readonly winResult: WinResult | null;
}

export type ApplyMoveResult =
  | {
      readonly ok: false;
      readonly reason: InvalidMoveCode;
      readonly forbiddenReason?: ForbiddenReason;
    }
  | {
      readonly ok: true;
      readonly state: GameState;
      readonly lastMove: Move;
    };

export interface AiSearchOptions {
  readonly difficulty: Difficulty;
  readonly ruleMode: RuleMode;
  readonly color: Color;
  readonly timeBudgetMs?: number;
  readonly rng?: () => number;
  readonly kind?: AiRequestKind;
}

export interface AiSearchResult {
  readonly move: Coord | null;
  readonly score: number;
  readonly depth: number;
  readonly nodes: number;
  readonly elapsedMs: number;
  readonly vcfFound?: boolean;
  readonly noLegalMoves?: boolean;
  readonly pv?: readonly Coord[];
}

export type HintReason = 'win' | 'block' | 'vcf' | 'best' | 'no-legal-move';

export interface HintResult {
  readonly move: Coord | null;
  readonly score: number;
  readonly reason: HintReason;
  readonly elapsedMs: number;
}

export type AiRequestKind = 'move' | 'hint';

export interface AiComputeRequest {
  readonly type: 'compute';
  readonly requestId: number;
  readonly kind: AiRequestKind;
  readonly boardSize: BoardSize;
  readonly cells: Uint8Array;
  readonly ruleMode: RuleMode;
  readonly color: Color;
  readonly difficulty: Difficulty;
  readonly timeBudgetMs?: number;
}

export interface AiCancelRequest {
  readonly type: 'cancel';
  readonly requestId: number;
}

export type AiRequest = AiComputeRequest | AiCancelRequest;

export type AiResponse =
  | {
      readonly type: 'result';
      readonly requestId: number;
      readonly kind: AiRequestKind;
      readonly result: AiSearchResult;
    }
  | { readonly type: 'cancelled'; readonly requestId: number }
  | { readonly type: 'error'; readonly requestId: number; readonly message: string };

export const DIFFICULTY_BOARD_SIZE: Readonly<Record<Difficulty, BoardSize>> = {
  beginner: 11,
  easy: 11,
  advanced: 15,
  master: 15,
};

export const DIFFICULTY_LABELS: Readonly<Record<Difficulty, string>> = {
  beginner: '入門',
  easy: '輕鬆',
  advanced: '進階',
  master: '高手',
};

export const FORBIDDEN_REASON_LABELS: Readonly<Record<ForbiddenReason, string>> = {
  'double-three': '三三禁手',
  'double-four': '四四禁手',
  overline: '長連禁手',
};

export const COLOR_TO_CELL: Readonly<Record<Color, StoneCell>> = {
  black: CELL_BLACK,
  white: CELL_WHITE,
};

export const CELL_TO_COLOR: Readonly<Record<Cell, Color | null>> = {
  [CELL_EMPTY]: null,
  [CELL_BLACK]: 'black',
  [CELL_WHITE]: 'white',
};

export const DIRECTIONS: readonly (readonly [dr: number, dc: number])[] = [
  [0, 1],
  [1, 0],
  [1, 1],
  [1, -1],
];
