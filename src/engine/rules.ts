import { checkForbidden } from './renju';
import {
  CELL_EMPTY,
  CELL_TO_COLOR,
  COLOR_TO_CELL,
  DIRECTIONS,
} from './types';
import type {
  ApplyMoveResult,
  Board,
  BoardSize,
  Cell,
  Color,
  Coord,
  FiveLine,
  GameState,
  GameStatus,
  Move,
  MoveValidationResult,
  RuleMode,
  StoneCell,
  WinResult,
} from './types';

export function isInBounds(size: BoardSize, row: number, col: number): boolean {
  return (
    Number.isInteger(row) &&
    Number.isInteger(col) &&
    row >= 0 &&
    row < size &&
    col >= 0 &&
    col < size
  );
}

export function toIndex(size: BoardSize, row: number, col: number): number {
  return row * size + col;
}

export function fromIndex(size: BoardSize, index: number): Coord {
  return { row: Math.floor(index / size), col: index % size };
}

export function getCenter(size: BoardSize): Coord {
  const half = Math.floor(size / 2);
  return { row: half, col: half };
}

export function oppositeColor(color: Color): Color {
  return color === 'black' ? 'white' : 'black';
}

export function createBoard(size: BoardSize): Board {
  return { size, cells: new Uint8Array(size * size) };
}

export function cloneBoard(board: Board): Board {
  return { size: board.size, cells: board.cells.slice() };
}

export function boardFromMoves(size: BoardSize, moves: readonly Move[]): Board {
  const cells = new Uint8Array(size * size);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    if (!isInBounds(size, m.row, m.col)) {
      throw new Error(`Move out of bounds: (${m.row}, ${m.col}) on ${size}x${size}`);
    }
    const idx = toIndex(size, m.row, m.col);
    if (cells[idx] !== CELL_EMPTY) {
      throw new Error(`Duplicate move coordinate: (${m.row}, ${m.col})`);
    }
    cells[idx] = COLOR_TO_CELL[m.color];
  }
  return { size, cells };
}

export function createGameState(size: BoardSize, ruleMode: RuleMode): GameState {
  return {
    size,
    cells: new Uint8Array(size * size),
    ruleMode,
    nextColor: 'black',
    moves: [],
    status: 'playing',
    winResult: null,
  };
}

export function getRunSpanRaw(
  cells: Uint8Array,
  size: BoardSize,
  row: number,
  col: number,
  dr: number,
  dc: number,
  cell: StoneCell,
): { neg: number; pos: number; length: number } {
  let neg = 0;
  let r = row - dr;
  let c = col - dc;
  while (r >= 0 && r < size && c >= 0 && c < size && cells[r * size + c] === cell) {
    neg += 1;
    r -= dr;
    c -= dc;
  }

  let pos = 0;
  r = row + dr;
  c = col + dc;
  while (r >= 0 && r < size && c >= 0 && c < size && cells[r * size + c] === cell) {
    pos += 1;
    r += dr;
    c += dc;
  }

  return { neg, pos, length: neg + 1 + pos };
}

export function getRunSpan(
  board: Board,
  row: number,
  col: number,
  dr: number,
  dc: number,
  cell: StoneCell,
): { neg: number; pos: number; length: number } {
  return getRunSpanRaw(board.cells, board.size, row, col, dr, dc, cell);
}

export function checkWinAt(
  board: Board,
  row: number,
  col: number,
  color: Color,
  ruleMode: RuleMode,
): WinResult | null {
  const { size, cells } = board;
  if (!isInBounds(size, row, col)) return null;
  const cell = COLOR_TO_CELL[color];
  if (cells[toIndex(size, row, col)] !== cell) return null;

  const requireExactFive = ruleMode === 'renju' && color === 'black';

  for (let d = 0; d < 4; d++) {
    const [dr, dc] = DIRECTIONS[d];
    const { neg, length } = getRunSpanRaw(cells, size, row, col, dr, dc, cell);
    // Do NOT abort early on length >= 6 in Renju; another axis may contain an exact 5.
    const isWin = requireExactFive ? length === 5 : length >= 5;
    if (isWin) {
      const runStartR = row - neg * dr;
      const runStartC = col - neg * dc;
      const startOffset = Math.min(Math.max(0, neg - 2), length - 5);
      const winLine: FiveLine = [
        { row: runStartR + startOffset * dr, col: runStartC + startOffset * dc },
        { row: runStartR + (startOffset + 1) * dr, col: runStartC + (startOffset + 1) * dc },
        { row: runStartR + (startOffset + 2) * dr, col: runStartC + (startOffset + 2) * dc },
        { row: runStartR + (startOffset + 3) * dr, col: runStartC + (startOffset + 3) * dc },
        { row: runStartR + (startOffset + 4) * dr, col: runStartC + (startOffset + 4) * dc },
      ];
      return { winner: color, winLine };
    }
  }

  return null;
}

export function checkWin(board: Board, ruleMode: RuleMode): WinResult | null {
  const { size, cells } = board;
  for (let row = 0; row < size; row++) {
    const rowOffset = row * size;
    for (let col = 0; col < size; col++) {
      const val = cells[rowOffset + col] as Cell;
      if (val === CELL_EMPTY) continue;
      const color = CELL_TO_COLOR[val];
      if (color === null) continue;
      const win = checkWinAt(board, row, col, color, ruleMode);
      if (win !== null) return win;
    }
  }
  return null;
}

export function isBoardFull(board: Board): boolean {
  const { cells } = board;
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === CELL_EMPTY) return false;
  }
  return true;
}

export function validateMove(
  board: Board,
  row: number,
  col: number,
  color: Color,
  ruleMode: RuleMode,
): MoveValidationResult {
  if (!isInBounds(board.size, row, col)) {
    return { valid: false, code: 'out-of-bounds' };
  }
  if (board.cells[toIndex(board.size, row, col)] !== CELL_EMPTY) {
    return { valid: false, code: 'occupied' };
  }
  if (ruleMode === 'renju' && color === 'black') {
    const forbidden = checkForbidden(board, row, col);
    if (forbidden.forbidden) {
      return { valid: false, code: 'forbidden', forbiddenReason: forbidden.reason };
    }
  }
  return { valid: true };
}

export function applyMove(state: GameState, row: number, col: number): ApplyMoveResult {
  if (state.status !== 'playing') {
    return { ok: false, reason: 'game-over' };
  }

  const board: Board = { size: state.size, cells: state.cells };
  const validation = validateMove(board, row, col, state.nextColor, state.ruleMode);
  if (!validation.valid) {
    if (validation.forbiddenReason !== undefined) {
      return {
        ok: false,
        reason: validation.code,
        forbiddenReason: validation.forbiddenReason,
      };
    }
    return { ok: false, reason: validation.code };
  }

  const nextCells = state.cells.slice();
  nextCells[toIndex(state.size, row, col)] = COLOR_TO_CELL[state.nextColor];
  const nextBoard: Board = { size: state.size, cells: nextCells };
  const lastMove: Move = { row, col, color: state.nextColor };
  const nextMoves = [...state.moves, lastMove];

  // Check win strictly before draw so a 5-in-a-row on the last cell wins.
  const winResult = checkWinAt(nextBoard, row, col, state.nextColor, state.ruleMode);
  let status: GameStatus;
  if (winResult !== null) {
    status = winResult.winner === 'black' ? 'black_win' : 'white_win';
  } else if (nextMoves.length === state.size * state.size) {
    status = 'draw';
  } else {
    status = 'playing';
  }

  return {
    ok: true,
    lastMove,
    state: {
      size: state.size,
      cells: nextCells,
      ruleMode: state.ruleMode,
      nextColor: oppositeColor(state.nextColor),
      moves: nextMoves,
      status,
      winResult,
    },
  };
}
