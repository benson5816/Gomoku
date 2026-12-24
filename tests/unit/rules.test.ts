import { describe, expect, it } from 'vitest';
import {
  applyMove,
  boardFromMoves,
  checkWin,
  checkWinAt,
  cloneBoard,
  createBoard,
  createGameState,
  fromIndex,
  getCenter,
  isBoardFull,
  isInBounds,
  oppositeColor,
  toIndex,
  validateMove,
} from '../../src/engine/rules';
import { CELL_BLACK, CELL_EMPTY, CELL_WHITE, COLOR_TO_CELL } from '../../src/engine/types';
import type { Board, BoardSize, Color, GameState, Move } from '../../src/engine/types';

function makeBoard(
  size: BoardSize,
  blacks: ReadonlyArray<readonly [number, number]>,
  whites: ReadonlyArray<readonly [number, number]> = [],
): Board {
  const board = createBoard(size);
  for (const [r, c] of blacks) {
    board.cells[toIndex(size, r, c)] = CELL_BLACK;
  }
  for (const [r, c] of whites) {
    board.cells[toIndex(size, r, c)] = CELL_WHITE;
  }
  return board;
}

function buildDrawMoves(size: BoardSize): Move[] {
  const blacks: Array<[number, number]> = [];
  const whites: Array<[number, number]> = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if ((Math.floor(r / 2) + c) % 2 === 0) {
        blacks.push([r, c]);
      } else {
        whites.push([r, c]);
      }
    }
  }
  const moves: Move[] = [];
  const maxLen = Math.max(blacks.length, whites.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < blacks.length) moves.push({ row: blacks[i][0], col: blacks[i][1], color: 'black' });
    if (i < whites.length) moves.push({ row: whites[i][0], col: whites[i][1], color: 'white' });
  }
  return moves;
}

describe('B1–B3: core board rules and win/draw detection', () => {
  it('provides accurate coordinate, center, and color helpers for 11x11 and 15x15', () => {
    expect(getCenter(11)).toEqual({ row: 5, col: 5 });
    expect(getCenter(15)).toEqual({ row: 7, col: 7 });
    expect(oppositeColor('black')).toBe('white');
    expect(oppositeColor('white')).toBe('black');

    expect(isInBounds(11, 0, 0)).toBe(true);
    expect(isInBounds(11, 10, 10)).toBe(true);
    expect(isInBounds(11, -1, 0)).toBe(false);
    expect(isInBounds(11, 11, 0)).toBe(false);
    expect(isInBounds(15, 14, 14)).toBe(true);
    expect(isInBounds(15, 15, 0)).toBe(false);
    expect(isInBounds(15, 1.5, 0)).toBe(false);

    expect(fromIndex(15, toIndex(15, 9, 13))).toEqual({ row: 9, col: 13 });
    expect(fromIndex(11, toIndex(11, 10, 2))).toEqual({ row: 10, col: 2 });
  });

  it('throws when boardFromMoves receives out-of-bounds or duplicate coordinates', () => {
    expect(() => boardFromMoves(11, [{ row: 11, col: 0, color: 'black' }])).toThrow();
    expect(() =>
      boardFromMoves(11, [
        { row: 5, col: 5, color: 'black' },
        { row: 5, col: 5, color: 'white' },
      ]),
    ).toThrow();
  });

  it('B1: detects four-axis 5-in-a-row including corner (0,0) and exact 5-stone winLine', () => {
    for (const size of [11, 15] as const) {
      const dirs: ReadonlyArray<readonly [number, number]> = [
        [0, 1],
        [1, 0],
        [1, 1],
      ];
      for (const [dr, dc] of dirs) {
        const stones = Array.from({ length: 5 }, (_, i) => [i * dr, i * dc] as const);
        const board = makeBoard(size, stones);
        const win = checkWinAt(board, 0, 0, 'black', 'freestyle');
        expect(win).not.toBeNull();
        expect(win?.winner).toBe('black');
        expect(win?.winLine).toHaveLength(5);
        expect(win?.winLine).toEqual(stones.map(([row, col]) => ({ row, col })));
      }

      const anti = Array.from({ length: 5 }, (_, i) => [i, 4 - i] as const);
      const antiBoard = makeBoard(size, [], anti);
      const antiWin = checkWinAt(antiBoard, 2, 2, 'white', 'renju');
      expect(antiWin?.winner).toBe('white');
      expect(antiWin?.winLine).toEqual(anti.map(([row, col]) => ({ row, col })));
    }
  });

  it('B1/B3: wins on 6+ stones in freestyle and White renju with centered 5-stone winLine', () => {
    const sevenBlack = makeBoard(15, [
      [7, 4],
      [7, 5],
      [7, 6],
      [7, 7],
      [7, 8],
      [7, 9],
      [7, 10],
    ]);

    const midWin = checkWinAt(sevenBlack, 7, 7, 'black', 'freestyle');
    expect(midWin?.winner).toBe('black');
    expect(midWin?.winLine.map((p) => p.col)).toEqual([5, 6, 7, 8, 9]);

    const edgeWin = checkWinAt(sevenBlack, 7, 4, 'black', 'freestyle');
    expect(edgeWin?.winLine).toHaveLength(5);
    expect(edgeWin?.winLine).toContainEqual({ row: 7, col: 4 });

    expect(checkWinAt(sevenBlack, 7, 7, 'black', 'renju')).toBeNull();
    expect(checkWin(sevenBlack, 'renju')).toBeNull();

    const sixWhite = makeBoard(15, [], [
      [3, 3],
      [4, 4],
      [5, 5],
      [6, 6],
      [7, 7],
      [8, 8],
    ]);
    const whiteRenjuWin = checkWinAt(sixWhite, 5, 5, 'white', 'renju');
    expect(whiteRenjuWin?.winner).toBe('white');
    expect(whiteRenjuWin?.winLine).toHaveLength(5);
    expect(whiteRenjuWin?.winLine).toContainEqual({ row: 5, col: 5 });
  });

  it('does not short-circuit checkWinAt on Renju Black overline when another axis has exact 5', () => {
    const board = makeBoard(15, [
      [7, 5],
      [7, 6],
      [7, 7],
      [7, 8],
      [7, 9],
      [4, 7],
      [5, 7],
      [6, 7],
      [8, 7],
      [9, 7],
    ]);
    const win = checkWinAt(board, 7, 7, 'black', 'renju');
    expect(win?.winner).toBe('black');
    expect(win?.winLine.map((p) => p.col)).toEqual([5, 6, 7, 8, 9]);
  });

  it('B2: detects draw on full 11x11 (121) and 15x15 (225) boards and checks win before draw', () => {
    for (const size of [11, 15] as const) {
      const moves = buildDrawMoves(size);
      expect(moves).toHaveLength(size * size);
      const preMoves = moves.slice(0, -1);
      const last = moves[moves.length - 1];
      const board = boardFromMoves(size, preMoves);
      expect(isBoardFull(board)).toBe(false);
      expect(checkWin(board, 'freestyle')).toBeNull();

      const drawState: GameState = {
        size,
        cells: board.cells,
        ruleMode: 'freestyle',
        nextColor: last.color,
        moves: preMoves,
        status: 'playing',
        winResult: null,
      };
      const drawRes = applyMove(drawState, last.row, last.col);
      expect(drawRes.ok).toBe(true);
      if (drawRes.ok) {
        expect(drawRes.state.status).toBe('draw');
        expect(isBoardFull({ size, cells: drawRes.state.cells })).toBe(true);
      }

      const winCells = board.cells.slice();
      for (let k = 1; k <= 4; k++) {
        const col = last.col >= 4 ? last.col - k : last.col + k;
        winCells[toIndex(size, last.row, col)] = COLOR_TO_CELL[last.color];
      }
      const lastWinState: GameState = {
        size,
        cells: winCells,
        ruleMode: 'freestyle',
        nextColor: last.color,
        moves: preMoves,
        status: 'playing',
        winResult: null,
      };
      const winRes = applyMove(lastWinState, last.row, last.col);
      expect(winRes.ok).toBe(true);
      if (winRes.ok) {
        const expectedStatus = last.color === 'black' ? 'black_win' : 'white_win';
        expect(winRes.state.status).toBe(expectedStatus);
        expect(winRes.state.winResult?.winLine).toHaveLength(5);
      }
    }
  });

  it('validates bounds, occupancy, game-over, forbidden moves, and keeps applyMove immutable', () => {
    const start = createGameState(15, 'renju');
    const board = cloneBoard({ size: start.size, cells: start.cells });
    expect(validateMove(board, -1, 0, 'black', 'renju')).toEqual({
      valid: false,
      code: 'out-of-bounds',
    });

    const first = applyMove(start, 7, 7);
    expect(first.ok).toBe(true);
    expect(start.cells[toIndex(15, 7, 7)]).toBe(CELL_EMPTY);
    expect(start.moves).toHaveLength(0);

    if (first.ok) {
      const occ = applyMove(first.state, 7, 7);
      expect(occ).toEqual({ ok: false, reason: 'occupied' });
    }

    const ended: GameState = {
      ...start,
      status: 'black_win',
    };
    expect(applyMove(ended, 0, 0)).toEqual({ ok: false, reason: 'game-over' });

    const foulBoard = makeBoard(15, [
      [7, 4],
      [7, 5],
      [7, 6],
      [7, 8],
      [7, 9],
    ]);
    const foulState: GameState = {
      size: 15,
      cells: foulBoard.cells,
      ruleMode: 'renju',
      nextColor: 'black' as Color,
      moves: [],
      status: 'playing',
      winResult: null,
    };
    const foulRes = applyMove(foulState, 7, 7);
    expect(foulRes).toEqual({
      ok: false,
      reason: 'forbidden',
      forbiddenReason: 'overline',
    });
  });
});
